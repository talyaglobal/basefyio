package basefyio

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func newTestClient(t *testing.T, h http.HandlerFunc) (*Client, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	c, err := NewClient(Options{URL: srv.URL, Key: "anon-key", ProjectID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	return c, srv
}

func TestBaseURLGetsAPIPrefix(t *testing.T) {
	for _, in := range []string{"https://api.basefyio.com", "https://api.basefyio.com/", "https://api.basefyio.com/api/"} {
		got, err := normalizeBaseURL(in)
		if err != nil || got != "https://api.basefyio.com/api" {
			t.Fatalf("%q -> %q, %v", in, got, err)
		}
	}
	if _, err := normalizeBaseURL("  "); err == nil {
		t.Fatal("empty url must fail")
	}
}

func TestMissingKeyFails(t *testing.T) {
	t.Setenv("BASEFYIO_ANON_KEY", "")
	if _, err := NewClient(Options{URL: "https://x"}); err == nil {
		t.Fatal("expected an error without a key")
	}
}

func TestSelectBuildsTheQueryStringAndReadsRowsAndCount(t *testing.T) {
	var got *http.Request
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		got = r
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":1,"title":"a"},{"id":2,"title":"b"}],"count":42}`))
	})
	res, err := c.From("todos").Select("id,title").Eq("done", false).Gte("id", 1).Order("id", true).Limit(2).Offset(4).Execute()
	if err != nil {
		t.Fatal(err)
	}
	if got.URL.Path != "/api/rest/v1/todos" || got.Method != "GET" {
		t.Fatalf("%s %s", got.Method, got.URL.Path)
	}
	q := got.URL.Query()
	want := map[string]string{"select": "id,title", "done": "eq.false", "id": "gte.1", "order": "id.desc", "limit": "2", "offset": "4"}
	for k, v := range want {
		if q.Get(k) != v {
			t.Errorf("%s = %q, want %q", k, q.Get(k), v)
		}
	}
	if got.Header.Get("apikey") != "anon-key" {
		t.Error("the project key must travel in the apikey header")
	}
	if got.Header.Get("Authorization") != "" {
		t.Error("the key must not be mirrored into Authorization")
	}
	if len(res.Rows) != 2 || res.Count == nil || *res.Count != 42 {
		t.Fatalf("rows=%v count=%v", res.Rows, res.Count)
	}
}

func TestFiltersRender(t *testing.T) {
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {})
	q := c.From("t").In("status", "open", "in progress", "a,b").IsNull("deleted_at").Not("role", "eq", "admin").Or("a.eq.1,b.eq.2")
	got := map[string]string{}
	for _, kv := range q.Params() {
		got[kv[0]] = kv[1]
	}
	want := map[string]string{
		"status":     `in.(open,"in progress","a,b")`,
		"deleted_at": "is.null",
		"role":       "not.eq.admin",
		"or":         "(a.eq.1,b.eq.2)",
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %q, want %q", k, got[k], v)
		}
	}
}

func TestBuildErrorsAreReturnedByExecute(t *testing.T) {
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) { t.Error("no request must be sent") })
	if _, err := c.From("t").Filter("a", "bogus", 1).Execute(); err == nil {
		t.Error("unknown operator")
	}
	if _, err := c.From("t").Limit(-1).Execute(); err == nil {
		t.Error("negative limit")
	}
	if _, err := c.From("t").In("a", `both'"`).Execute(); err == nil {
		t.Error("value with both quotes")
	}
	if _, err := c.From("").Execute(); err == nil {
		t.Error("empty table")
	}
}

func TestInsertUpdateDelete(t *testing.T) {
	var calls []string
	var bodies []string
	var prefer []string
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		prefer = append(prefer, r.Header.Get("Prefer"))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"id":7}]`))
	})
	if _, err := c.From("todos").Insert(Row{"title": "x"}).Execute(); err != nil {
		t.Fatal(err)
	}
	if _, err := c.From("todos").Update(Row{"done": true}).Eq("id", 7).Execute(); err != nil {
		t.Fatal(err)
	}
	if _, err := c.From("todos").Delete().Eq("id", 7).Returning(ReturningMinimal).Execute(); err != nil {
		t.Fatal(err)
	}
	if calls[0] != "POST /api/rest/v1/todos" || calls[1] != "PATCH /api/rest/v1/todos?id=eq.7" || calls[2] != "DELETE /api/rest/v1/todos?id=eq.7" {
		t.Fatalf("%v", calls)
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(bodies[0]), &m); err != nil || m["title"] != "x" {
		t.Fatalf("body %q", bodies[0])
	}
	if prefer[0] != "return=representation" || prefer[2] != "" {
		t.Fatalf("prefer %v", prefer)
	}
}

func TestAPIErrorsCarryStatusCodeAndMessage(t *testing.T) {
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		_, _ = w.Write([]byte(`{"message":["a is required","b is invalid"],"code":"PGRST100","details":"near x"}`))
	})
	_, err := c.From("t").Execute()
	e, ok := err.(*Error)
	if !ok {
		t.Fatalf("%T %v", err, err)
	}
	if e.Status != 400 || e.Code != "PGRST100" || e.Message != "a is required; b is invalid" || e.Details != "near x" {
		t.Fatalf("%+v", e)
	}
}

func TestAPIErrorWithoutBodyUsesTheStatus(t *testing.T) {
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) })
	_, err := c.From("t").Execute()
	if e, ok := err.(*Error); !ok || e.Status != 503 || !strings.Contains(e.Message, "503") {
		t.Fatalf("%v", err)
	}
}

func TestRPCAndSQL(t *testing.T) {
	var paths []string
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/sql/execute") {
			_, _ = w.Write([]byte(`{"rows":[{"n":1}]}`))
			return
		}
		_, _ = w.Write([]byte(`[{"ok":true}]`))
	})
	if rows, err := c.RPC("my fn", map[string]any{"a": 1}); err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	if rows, err := c.SQL("select $1::int as n", 1); err != nil || rows[0]["n"] == nil {
		t.Fatal(rows, err)
	}
	if paths[0] != "/api/rest/v1/rpc/my%20fn" && !strings.HasSuffix(paths[0], "/rpc/my fn") {
		t.Fatalf("%v", paths)
	}
	c2, _ := NewClient(Options{URL: "https://x", Key: "k"})
	if _, err := c2.SQL("select 1"); err == nil {
		t.Error("SQL needs a project id")
	}
	if _, err := c2.Storage(); err == nil {
		t.Error("Storage needs a project id")
	}
}

func TestFormatValue(t *testing.T) {
	ts := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	for in, want := range map[any]string{nil: "null", true: "true", false: "false", 7: "7", "x": "x"} {
		if FormatValue(in) != want {
			t.Errorf("%v", in)
		}
	}
	if !strings.HasPrefix(FormatValue(ts), "2026-12-01T10:00:00") {
		t.Error("time")
	}
	_ = url.Values{}
}
