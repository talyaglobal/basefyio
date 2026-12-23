package basefyio

import (
	"bytes"
	"io"
	"mime"
	"mime/multipart"
	"net/textproto"
	"net/url"
	"path"
	"strconv"
	"strings"
)

// StorageObject is one object (file) in a bucket as the API describes it.
type StorageObject = map[string]any

// Bucket is one storage bucket.
type Bucket struct {
	Name   string `json:"name"`
	Public bool   `json:"public"`
}

// SignedURL is a time-limited URL for one object.
type SignedURL struct {
	URL string `json:"url"`
}

// Storage manages the buckets of one project. What a key may do depends on its
// authority: with the anon key alone only Download is open; a signed-in user
// may list, upload, remove and sign URLs; bucket management needs the service
// key.
type Storage struct {
	http      *httpClient
	projectID string
}

func (s *Storage) base() string { return "/projects/" + url.PathEscape(s.projectID) + "/storage" }

// ListBuckets lists the project's buckets.
func (s *Storage) ListBuckets() ([]Bucket, error) {
	var out []Bucket
	err := s.http.doJSON(request{method: "GET", path: s.base() + "/buckets"}, &out)
	return out, err
}

// CreateBucket creates a bucket.
func (s *Storage) CreateBucket(name string, public bool) (*Bucket, error) {
	var out Bucket
	err := s.http.doJSON(request{method: "POST", path: s.base() + "/buckets", json: map[string]any{"name": name, "public": public}}, &out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// DeleteBucket deletes a bucket.
func (s *Storage) DeleteBucket(name string) error {
	return s.http.doJSON(request{method: "DELETE", path: s.base() + "/buckets/" + url.PathEscape(name)}, nil)
}

// UpdateBucket changes whether a bucket is public.
func (s *Storage) UpdateBucket(name string, public bool) (*Bucket, error) {
	var out Bucket
	err := s.http.doJSON(request{method: "PATCH", path: s.base() + "/buckets/" + url.PathEscape(name), json: map[string]any{"public": public}}, &out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// From returns the object operations of one bucket.
func (s *Storage) From(bucket string) *BucketAPI {
	return &BucketAPI{http: s.http, projectID: s.projectID, bucket: bucket}
}

// BucketAPI is the object operations of one bucket.
type BucketAPI struct {
	http      *httpClient
	projectID string
	bucket    string
}

func (b *BucketAPI) base() string {
	return "/projects/" + url.PathEscape(b.projectID) + "/storage/buckets/" + url.PathEscape(b.bucket)
}

// List lists objects, optionally under a prefix.
func (b *BucketAPI) List(prefix string) ([]StorageObject, error) {
	q := url.Values{}
	if prefix != "" {
		q.Set("prefix", prefix)
	}
	var out []StorageObject
	err := b.http.doJSON(request{method: "GET", path: b.base() + "/objects", query: q}, &out)
	return out, err
}

// Upload stores data as objectPath. contentType is guessed from the file name
// when empty, else application/octet-stream. One upload is capped by the platform (500 MB by default) and by the bucket's file size limit.
func (b *BucketAPI) Upload(objectPath string, data io.Reader, contentType string) (StorageObject, error) {
	filename := path.Base(objectPath)
	if filename == "." || filename == "/" || filename == "" {
		filename = "file"
	}
	if contentType == "" {
		contentType = mime.TypeByExtension(path.Ext(filename))
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", `form-data; name="file"; filename="`+strings.NewReplacer(`"`, "", "\r", "", "\n", "").Replace(filename)+`"`)
	h.Set("Content-Type", contentType)
	part, err := w.CreatePart(h)
	if err != nil {
		return nil, newError("%v", err)
	}
	if _, err := io.Copy(part, data); err != nil {
		return nil, newError("%v", err)
	}
	if err := w.Close(); err != nil {
		return nil, newError("%v", err)
	}
	var out StorageObject
	err = b.http.doJSON(request{
		method: "POST", path: b.base() + "/objects",
		query: url.Values{"path": {objectPath}},
		body:  &buf, ctype: w.FormDataContentType(),
	}, &out)
	return out, err
}

// Download returns the object's bytes.
func (b *BucketAPI) Download(objectPath string) ([]byte, error) {
	return b.http.doBytes(request{method: "GET", path: b.base() + "/objects/download", query: url.Values{"path": {objectPath}}})
}

// Remove deletes objects.
func (b *BucketAPI) Remove(paths ...string) error {
	return b.http.doJSON(request{method: "DELETE", path: b.base() + "/objects", json: map[string]any{"paths": paths}}, nil)
}

// CreateSignedURL returns a time-limited URL for one object; expiresIn is in seconds.
func (b *BucketAPI) CreateSignedURL(objectPath string, expiresIn int) (*SignedURL, error) {
	var out SignedURL
	err := b.http.doJSON(request{
		method: "GET", path: b.base() + "/objects/url",
		query: url.Values{"path": {objectPath}, "expiry": {strconv.Itoa(expiresIn)}},
	}, &out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// PublicURL is the permanent URL of an object in a public bucket, or "" when
// the bucket is private.
func (b *BucketAPI) PublicURL(objectPath string) (string, error) {
	var out struct {
		Public bool   `json:"public"`
		URL    string `json:"url"`
	}
	if err := b.http.doJSON(request{method: "GET", path: b.base() + "/public-url", query: url.Values{"path": {objectPath}}}, &out); err != nil {
		return "", err
	}
	if !out.Public {
		return "", nil
	}
	return out.URL, nil
}
