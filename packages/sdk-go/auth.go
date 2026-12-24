package basefyio

import (
	"sync"
	"time"
)

// Tokens is what the sign-up, sign-in and refresh routes return.
type Tokens struct {
	AccessToken   string `json:"accessToken"`
	RefreshToken  string `json:"refreshToken"`
	ExpiresIn     int    `json:"expiresIn"`
	TokenType     string `json:"tokenType"`
	UserID        string `json:"userId"`
	EmailVerified *bool  `json:"emailVerified"`
}

// Session is the signed-in user's state kept on the client.
type Session struct {
	AccessToken  string
	RefreshToken string
	ExpiresAt    time.Time
	TokenType    string
	UserID       string
}

// AuthOptions carries the optional fields of SignUp.
type AuthOptions struct {
	FirstName    string
	LastName     string
	CaptchaToken string
}

// Auth signs users up and in and keeps their session on the client. After
// SignIn every request carries "Authorization: Bearer <token>" beside the
// project key, so the data API runs as that user. With auto refresh (the
// default) a token about to expire is refreshed right before it is used.
type Auth struct {
	http        *httpClient
	autoRefresh bool
	now         func() time.Time

	mu         sync.Mutex
	session    *Session
	refreshing bool
}

func newAuth(h *httpClient, autoRefresh bool) *Auth {
	return &Auth{http: h, autoRefresh: autoRefresh, now: time.Now}
}

// SignUp creates a user and signs them in.
func (a *Auth) SignUp(email, password string, opts *AuthOptions) (*Tokens, error) {
	body := map[string]any{"email": email, "password": password}
	if opts != nil {
		if opts.FirstName != "" {
			body["firstName"] = opts.FirstName
		}
		if opts.LastName != "" {
			body["lastName"] = opts.LastName
		}
		if opts.CaptchaToken != "" {
			body["captchaToken"] = opts.CaptchaToken
		}
	}
	return a.tokenCall("/rest/v1/auth/signup", body)
}

// SignIn signs a user in with email and password. captchaToken is only needed
// when the project turned on bot protection; pass "" otherwise.
func (a *Auth) SignIn(email, password, captchaToken string) (*Tokens, error) {
	body := map[string]any{"email": email, "password": password}
	if captchaToken != "" {
		body["captchaToken"] = captchaToken
	}
	return a.tokenCall("/rest/v1/auth/signin", body)
}

// SignOut forgets the session on this client. There is no server-side session
// to end.
func (a *Auth) SignOut() {
	a.mu.Lock()
	a.session = nil
	a.mu.Unlock()
}

// GetUser returns the signed-in user's profile as the API sent it.
func (a *Auth) GetUser() (map[string]any, error) {
	if a.GetSession() == nil {
		return nil, newError("Not signed in")
	}
	var user map[string]any
	if err := a.http.doJSON(request{method: "GET", path: "/rest/v1/auth/me"}, &user); err != nil {
		return nil, err
	}
	return user, nil
}

// Refresh exchanges the refresh token for new tokens. A refusal of the
// token (400 or 401) ends the session; any other failure (no connection, 429,
// 5xx) keeps it so the caller can retry.
func (a *Auth) Refresh() (*Tokens, error) {
	a.mu.Lock()
	s := a.session
	if s == nil || s.RefreshToken == "" {
		a.mu.Unlock()
		return nil, newError("No refresh token available")
	}
	refresh := s.RefreshToken
	a.refreshing = true
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		a.refreshing = false
		a.mu.Unlock()
	}()
	var tokens Tokens
	err := a.http.doJSON(request{
		method: "POST", path: "/rest/v1/auth/refresh",
		json: map[string]any{"refreshToken": refresh}, noAuth: true,
	}, &tokens)
	if err != nil {
		if e, ok := err.(*Error); ok && (e.Status == 400 || e.Status == 401) {
			a.mu.Lock()
			if a.holds(refresh) {
				a.session = nil
			}
			a.mu.Unlock()
		}
		return nil, err
	}
	// Signed out, or somebody else signed in, while the request was under way.
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.holds(refresh) {
		return nil, newError("The session has ended")
	}
	a.storeSession(&tokens)
	return &tokens, nil
}

// holds reports whether the current session is still the one with this refresh
// token. The caller holds a.mu.
func (a *Auth) holds(refresh string) bool {
	return a.session != nil && a.session.RefreshToken == refresh
}

// GetSession returns a copy of the current session, or nil when signed out.
func (a *Auth) GetSession() *Session {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.session == nil {
		return nil
	}
	c := *a.session
	return &c
}

// SetAccessToken uses an access token obtained elsewhere (for example on a
// server that received it from a browser). No expiry is known, so it is never
// refreshed. It replaces the current session, whose refresh token belongs to
// another sign-in.
func (a *Auth) SetAccessToken(token string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.session = &Session{AccessToken: token, TokenType: "Bearer"}
}

// bearer is the token to send with the next request, refreshing it first when
// it is about to expire.
func (a *Auth) bearer() string {
	a.mu.Lock()
	s := a.session
	due := s != nil && a.autoRefresh && !a.refreshing && s.RefreshToken != "" &&
		!s.ExpiresAt.IsZero() && !a.now().Before(s.ExpiresAt.Add(-30*time.Second))
	a.mu.Unlock()
	if due {
		_, _ = a.Refresh()
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.session == nil {
		return ""
	}
	return a.session.AccessToken
}

func (a *Auth) tokenCall(path string, body map[string]any) (*Tokens, error) {
	var tokens Tokens
	if err := a.http.doJSON(request{method: "POST", path: path, json: body, noAuth: true}, &tokens); err != nil {
		return nil, err
	}
	a.setSession(&tokens)
	return &tokens, nil
}

func (a *Auth) setSession(t *Tokens) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.storeSession(t)
}

// storeSession is setSession for a caller that holds a.mu.
func (a *Auth) storeSession(t *Tokens) {
	if t == nil || t.AccessToken == "" {
		return
	}
	ttl := t.ExpiresIn
	if ttl <= 0 {
		ttl = 300
	}
	typ := t.TokenType
	if typ == "" {
		typ = "Bearer"
	}
	a.session = &Session{
		AccessToken:  t.AccessToken,
		RefreshToken: t.RefreshToken,
		ExpiresAt:    a.now().Add(time.Duration(ttl) * time.Second),
		TokenType:    typ,
		UserID:       t.UserID,
	}
}
