package basefyio

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestSignInKeepsTheSessionAndSendsTheBearer(t *testing.T) {
	var authz []string
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		authz = append(authz, r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/rest/v1/auth/signin":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["email"] != "a@b.co" || body["captchaToken"] != "cap" {
				t.Errorf("body %v", body)
			}
			_, _ = w.Write([]byte(`{"accessToken":"at1","refreshToken":"rt1","expiresIn":3600,"userId":"u1"}`))
		case "/api/rest/v1/auth/me":
			_, _ = w.Write([]byte(`{"id":"u1","email":"a@b.co"}`))
		default:
			w.WriteHeader(404)
		}
	})
	if _, err := c.Auth.SignIn("a@b.co", "pw", "cap"); err != nil {
		t.Fatal(err)
	}
	user, err := c.Auth.GetUser()
	if err != nil || user["id"] != "u1" {
		t.Fatal(user, err)
	}
	if authz[0] != "" {
		t.Error("sign-in must not send a bearer")
	}
	if authz[1] != "Bearer at1" {
		t.Errorf("me sent %q", authz[1])
	}
	if s := c.Auth.GetSession(); s == nil || s.UserID != "u1" {
		t.Fatalf("%+v", s)
	}
	c.Auth.SignOut()
	if c.Auth.GetSession() != nil {
		t.Error("signed out")
	}
	if _, err := c.Auth.GetUser(); err == nil {
		t.Error("GetUser without a session must fail")
	}
}

func TestSignUpSendsOptionalFields(t *testing.T) {
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["firstName"] != "Ada" || body["lastName"] != "L" {
			t.Errorf("%v", body)
		}
		if _, ok := body["captchaToken"]; ok {
			t.Error("no captcha token was given")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"accessToken":"a","refreshToken":"r","expiresIn":60}`))
	})
	if _, err := c.Auth.SignUp("a@b.co", "pw", &AuthOptions{FirstName: "Ada", LastName: "L"}); err != nil {
		t.Fatal(err)
	}
}

func TestAnExpiringTokenIsRefreshedBeforeUse(t *testing.T) {
	var seen []string
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.Path+" "+r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/auth/refresh") {
			_, _ = w.Write([]byte(`{"accessToken":"at2","refreshToken":"rt2","expiresIn":3600}`))
			return
		}
		_, _ = w.Write([]byte(`[]`))
	})
	c.Auth.setSession(&Tokens{AccessToken: "at1", RefreshToken: "rt1", ExpiresIn: 10})
	if _, err := c.From("t").Execute(); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 || !strings.HasSuffix(seen[0], "/auth/refresh ") || !strings.HasSuffix(seen[1], "Bearer at2") {
		t.Fatalf("%v", seen)
	}
}

func TestARefusedRefreshEndsTheSessionButATransportFailureKeepsIt(t *testing.T) {
	c, srv := newTestClient(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) })
	c.Auth.setSession(&Tokens{AccessToken: "a", RefreshToken: "r", ExpiresIn: 3600})
	if _, err := c.Auth.Refresh(); err == nil {
		t.Fatal("401 must be an error")
	}
	if c.Auth.GetSession() != nil {
		t.Error("a refused refresh ends the session")
	}

	c.Auth.setSession(&Tokens{AccessToken: "a", RefreshToken: "r", ExpiresIn: 3600})
	srv.Close()
	if _, err := c.Auth.Refresh(); err == nil {
		t.Fatal("a closed server must fail")
	}
	if c.Auth.GetSession() == nil {
		t.Error("a network failure keeps the session so the caller can retry")
	}
}

func TestOnlyARefusedTokenEndsTheSession(t *testing.T) {
	for _, status := range []int{403, 408, 429, 503} {
		c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) })
		c.Auth.setSession(&Tokens{AccessToken: "a", RefreshToken: "r", ExpiresIn: 3600})
		if _, err := c.Auth.Refresh(); err == nil {
			t.Fatalf("%d must be an error", status)
		}
		if c.Auth.GetSession() == nil {
			t.Errorf("a %d signed the user out", status)
		}
	}
}

func TestALateRefreshDoesNotTouchAnotherSession(t *testing.T) {
	for _, status := range []int{200, 401} {
		var c *Client
		var during func()
		c, _ = newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
			during()
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"accessToken":"late","refreshToken":"late-r","expiresIn":3600}`))
		})

		during = func() { c.Auth.SignOut() }
		c.Auth.setSession(&Tokens{AccessToken: "a", RefreshToken: "r", ExpiresIn: 3600})
		if _, err := c.Auth.Refresh(); err == nil {
			t.Error("the session has ended, so there is nothing to return")
		}
		if c.Auth.GetSession() != nil {
			t.Error("the refresh signed the user back in")
		}

		during = func() { c.Auth.setSession(&Tokens{AccessToken: "b", RefreshToken: "rb", ExpiresIn: 3600}) }
		c.Auth.setSession(&Tokens{AccessToken: "a", RefreshToken: "r", ExpiresIn: 3600})
		_, _ = c.Auth.Refresh()
		if s := c.Auth.GetSession(); s == nil || s.AccessToken != "b" {
			t.Errorf("the other user's session changed: %v", s)
		}
	}
}

func TestSetAccessTokenReplacesTheSession(t *testing.T) {
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ext" {
			t.Errorf("%s with auth %q", r.URL.Path, r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[]`))
	})
	c.Auth.setSession(&Tokens{AccessToken: "a", RefreshToken: "r", ExpiresIn: 1})
	c.Auth.SetAccessToken("ext")
	if _, err := c.From("t").Execute(); err != nil {
		t.Fatal(err)
	}
	if s := c.Auth.GetSession(); s == nil || s.RefreshToken != "" {
		t.Errorf("the old refresh token is still there: %v", s)
	}
}

func TestSetAccessTokenIsNeverRefreshed(t *testing.T) {
	var n int
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		n++
		if r.Header.Get("Authorization") != "Bearer ext" {
			t.Errorf("auth %q", r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[]`))
	})
	c.Auth.SetAccessToken("ext")
	c.Auth.now = func() time.Time { return time.Now().Add(24 * time.Hour) }
	if _, err := c.From("t").Execute(); err != nil || n != 1 {
		t.Fatal(err, n)
	}
}
