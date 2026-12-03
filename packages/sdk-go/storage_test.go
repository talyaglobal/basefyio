package basefyio

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestStorageUploadSendsAMultipartFile(t *testing.T) {
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/projects/p1/storage/buckets/avatars/objects" {
			t.Errorf("%s %s", r.Method, r.URL.Path)
		}
		if r.URL.Query().Get("path") != "me/photo.png" {
			t.Errorf("path %q", r.URL.Query().Get("path"))
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Fatal(err)
		}
		f, hdr, err := r.FormFile("file")
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(f)
		if string(b) != "PNGDATA" || hdr.Filename != "photo.png" || hdr.Header.Get("Content-Type") != "image/png" {
			t.Errorf("%q %q %q", b, hdr.Filename, hdr.Header.Get("Content-Type"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"path":"me/photo.png"}`))
	})
	st, err := c.Storage()
	if err != nil {
		t.Fatal(err)
	}
	obj, err := st.From("avatars").Upload("me/photo.png", strings.NewReader("PNGDATA"), "")
	if err != nil || obj["path"] != "me/photo.png" {
		t.Fatal(obj, err)
	}
}

func TestStorageListDownloadRemoveSign(t *testing.T) {
	var seen []string
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
		switch {
		case strings.HasSuffix(r.URL.Path, "/objects/download"):
			_, _ = w.Write([]byte("raw bytes"))
		case strings.HasSuffix(r.URL.Path, "/objects/url"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"url":"https://signed"}`))
		case strings.HasSuffix(r.URL.Path, "/public-url"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"public":false}`))
		case r.Method == "DELETE":
			w.WriteHeader(204)
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"name":"a.txt"}]`))
		}
	})
	st, _ := c.Storage()
	b := st.From("docs")
	if objs, err := b.List("reports/"); err != nil || len(objs) != 1 {
		t.Fatal(objs, err)
	}
	if data, err := b.Download("a.txt"); err != nil || string(data) != "raw bytes" {
		t.Fatal(string(data), err)
	}
	if u, err := b.CreateSignedURL("a.txt", 600); err != nil || u.URL != "https://signed" {
		t.Fatal(u, err)
	}
	if err := b.Remove("a.txt", "b.txt"); err != nil {
		t.Fatal(err)
	}
	if u, err := b.PublicURL("a.txt"); err != nil || u != "" {
		t.Fatal("a private bucket has no public url", u, err)
	}
	want := []string{
		"GET /api/projects/p1/storage/buckets/docs/objects?prefix=reports%2F",
		"GET /api/projects/p1/storage/buckets/docs/objects/download?path=a.txt",
		"GET /api/projects/p1/storage/buckets/docs/objects/url?expiry=600&path=a.txt",
		"DELETE /api/projects/p1/storage/buckets/docs/objects?",
		"GET /api/projects/p1/storage/buckets/docs/public-url?path=a.txt",
	}
	for i, w := range want {
		if seen[i] != w {
			t.Errorf("call %d = %q, want %q", i, seen[i], w)
		}
	}
}

func TestBucketManagement(t *testing.T) {
	var seen []string
	c, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"name":"x","public":true}`))
	})
	st, _ := c.Storage()
	if b, err := st.CreateBucket("x", true); err != nil || !b.Public {
		t.Fatal(b, err)
	}
	if _, err := st.UpdateBucket("x", false); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteBucket("x"); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 3 || seen[0] != "POST /api/projects/p1/storage/buckets" || seen[1] != "PATCH /api/projects/p1/storage/buckets/x" || seen[2] != "DELETE /api/projects/p1/storage/buckets/x" {
		t.Fatalf("%v", seen)
	}
}
