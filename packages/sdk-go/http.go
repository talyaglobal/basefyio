package basefyio

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// DefaultAPIURL is used when no URL is given.
const DefaultAPIURL = "https://api.basefyio.com"

// normalizeBaseURL strips trailing slashes and adds the /api prefix when it is
// missing: "https://api.basefyio.com" and "https://api.basefyio.com/api/" both
// become "https://api.basefyio.com/api".
func normalizeBaseURL(raw string) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(raw), "/")
	if base == "" {
		return "", newError("url must not be empty")
	}
	if !strings.HasSuffix(base, "/api") {
		base += "/api"
	}
	return base, nil
}

// httpClient is the layer every module shares: one place decides the base URL,
// the headers each request carries and how a failure is reported.
type httpClient struct {
	baseURL string
	apiKey  string
	headers map[string]string
	token   func() string
	client  *http.Client
}

type request struct {
	method  string
	path    string
	query   url.Values
	json    any
	body    io.Reader
	ctype   string
	headers map[string]string
	noAuth  bool
}

func (h *httpClient) do(r request) (*http.Response, error) {
	u := h.baseURL + r.path
	if len(r.query) > 0 {
		u += "?" + r.query.Encode()
	}
	var body io.Reader = r.body
	ctype := r.ctype
	if r.json != nil {
		raw, err := json.Marshal(r.json)
		if err != nil {
			return nil, newError("cannot encode request body: %v", err)
		}
		body = bytes.NewReader(raw)
		ctype = "application/json"
	}
	req, err := http.NewRequest(r.method, u, body)
	if err != nil {
		return nil, newError("%v", err)
	}
	req.Header.Set("apikey", h.apiKey)
	for k, v := range h.headers {
		req.Header.Set(k, v)
	}
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	for k, v := range r.headers {
		req.Header.Set(k, v)
	}
	if !r.noAuth && h.token != nil {
		if t := h.token(); t != "" {
			req.Header.Set("Authorization", "Bearer "+t)
		}
	}
	resp, err := h.client.Do(req)
	if err != nil {
		return nil, newError("%v", err)
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return resp, nil
	}
	defer resp.Body.Close()
	return nil, errorFromResponse(resp)
}

// doJSON sends a request and decodes the JSON body into out (when out is not
// nil and the response is JSON).
func (h *httpClient) doJSON(r request, out any) error {
	resp, err := h.do(r)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if out == nil || resp.StatusCode == http.StatusNoContent {
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil
	}
	if !strings.Contains(resp.Header.Get("Content-Type"), "application/json") {
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return newError("cannot decode response: %v", err)
	}
	return nil
}

func (h *httpClient) doBytes(r request) ([]byte, error) {
	resp, err := h.do(r)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, newError("%v", err)
	}
	return data, nil
}

func errorFromResponse(resp *http.Response) *Error {
	e := &Error{Message: fmt.Sprintf("Request failed with status %d", resp.StatusCode), Status: resp.StatusCode}
	raw, _ := io.ReadAll(resp.Body)
	var body map[string]any
	if json.Unmarshal(raw, &body) != nil {
		return e
	}
	msg := body["message"]
	if msg == nil || msg == "" {
		msg = body["error"]
	}
	switch m := msg.(type) {
	case string:
		if m != "" {
			e.Message = m
		}
	case []any:
		parts := make([]string, 0, len(m))
		for _, p := range m {
			parts = append(parts, fmt.Sprint(p))
		}
		if len(parts) > 0 {
			e.Message = strings.Join(parts, "; ")
		}
	}
	if c, ok := body["code"]; ok && c != nil && c != "" {
		e.Code = fmt.Sprint(c)
	}
	if d, ok := body["details"]; ok && d != nil && d != "" {
		e.Details = fmt.Sprint(d)
	}
	return e
}
