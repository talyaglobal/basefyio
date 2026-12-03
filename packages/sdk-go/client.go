// Package basefyio is a client for one basefyio project: table queries,
// end-user authentication and file storage.
//
//	bf, err := basefyio.NewClient(basefyio.Options{
//		URL:       "https://api.basefyio.com",
//		Key:       os.Getenv("BASEFYIO_ANON_KEY"),
//		ProjectID: "<project id>", // needed for storage and SQL
//	})
//	res, err := bf.From("todos").Select("*").Eq("done", false).Execute()
package basefyio

import (
	"net/http"
	"net/url"
	"os"
	"time"
)

// Options configures a Client. URL, Key and ProjectID fall back to the
// environment variables BASEFYIO_API_URL, BASEFYIO_ANON_KEY and
// BASEFYIO_PROJECT_ID. The rest/v1 data and auth routes identify the project
// from the key, so ProjectID is only required for Storage and SQL.
type Options struct {
	URL       string
	Key       string
	ProjectID string
	// Headers are sent with every request.
	Headers map[string]string
	// Timeout of one request (default 30 s).
	Timeout time.Duration
	// DisableAutoRefresh stops the client refreshing a token about to expire.
	DisableAutoRefresh bool
	// HTTPClient replaces the default client (for tests and custom transports).
	HTTPClient *http.Client
}

// Client talks to one project.
type Client struct {
	// Auth signs users up and in and keeps their session.
	Auth      *Auth
	ProjectID string

	http *httpClient
}

// NewClient creates a Client.
func NewClient(opts Options) (*Client, error) {
	apiURL := firstNonEmpty(opts.URL, os.Getenv("BASEFYIO_API_URL"), DefaultAPIURL)
	key := firstNonEmpty(opts.Key, os.Getenv("BASEFYIO_ANON_KEY"))
	if key == "" {
		return nil, newError("Missing key. Set Options.Key or BASEFYIO_ANON_KEY.")
	}
	base, err := normalizeBaseURL(apiURL)
	if err != nil {
		return nil, err
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: timeout}
	}
	c := &Client{ProjectID: firstNonEmpty(opts.ProjectID, os.Getenv("BASEFYIO_PROJECT_ID"))}
	c.http = &httpClient{baseURL: base, apiKey: key, headers: opts.Headers, client: hc}
	c.Auth = newAuth(c.http, !opts.DisableAutoRefresh)
	c.http.token = c.Auth.bearer
	return c, nil
}

// APIURL is the normalised base URL every request goes to.
func (c *Client) APIURL() string { return c.http.baseURL }

// From starts a query on a table.
func (c *Client) From(table string) *Query { return newQuery(c.http, table) }

// RPC calls a database function by name with named arguments.
func (c *Client) RPC(fn string, args map[string]any) ([]Row, error) {
	if args == nil {
		args = map[string]any{}
	}
	var out []Row
	err := c.http.doJSON(request{method: "POST", path: "/rest/v1/rpc/" + url.PathEscape(fn), json: args}, &out)
	return out, err
}

// SQL runs a SQL statement with bound values ($1, $2 …): pass values in params,
// never inside the query string. Needs ProjectID.
func (c *Client) SQL(query string, params ...any) ([]Row, error) {
	if c.ProjectID == "" {
		return nil, newError("ProjectID is required for SQL(); set Options.ProjectID or BASEFYIO_PROJECT_ID.")
	}
	body := map[string]any{"projectId": c.ProjectID, "query": query}
	if len(params) > 0 {
		body["params"] = params
	}
	var out struct {
		Rows []Row `json:"rows"`
	}
	if err := c.http.doJSON(request{method: "POST", path: "/sql/execute", json: body}, &out); err != nil {
		return nil, err
	}
	return out.Rows, nil
}

// Storage returns the project's buckets. Needs ProjectID.
func (c *Client) Storage() (*Storage, error) {
	if c.ProjectID == "" {
		return nil, newError("ProjectID is required for Storage(); set Options.ProjectID or BASEFYIO_PROJECT_ID.")
	}
	return &Storage{http: c.http, projectID: c.ProjectID}, nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}
