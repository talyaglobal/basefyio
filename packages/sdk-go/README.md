# basefyio for Go

A client for one basefyio project: table queries, end-user sign-in and file storage. Standard library only.

```sh
go get github.com/talyaglobal/basefyio/packages/sdk-go
```

```go
import basefyio "github.com/talyaglobal/basefyio/packages/sdk-go"

bf, err := basefyio.NewClient(basefyio.Options{
    URL:       "https://api.basefyio.com",
    Key:       os.Getenv("BASEFYIO_ANON_KEY"),
    ProjectID: "<project id>", // needed for Storage() and SQL()
})

// Read
res, err := bf.From("todos").Select("id,title").Eq("done", false).Order("id", true).Limit(20).Execute()

// Write
_, err = bf.From("todos").Insert(basefyio.Row{"title": "write docs"}).Execute()
_, err = bf.From("todos").Update(basefyio.Row{"done": true}).Eq("id", 7).Execute()
_, err = bf.From("todos").Delete().Eq("id", 7).Execute()

// Sign a user in: later calls run as that user, and the token is refreshed before it expires
_, err = bf.Auth.SignIn("ada@example.com", "a long password", "")

// Storage
st, _ := bf.Storage()
_, err = st.From("avatars").Upload("me/photo.png", file, "")
```

`URL`, `Key` and `ProjectID` fall back to `BASEFYIO_API_URL`, `BASEFYIO_ANON_KEY` and `BASEFYIO_PROJECT_ID`.

## Errors

Every failure is an `*basefyio.Error` with `Status` (0 for a network failure), `Message`, `Code` and `Details`. Mistakes in a query chain (an unknown operator, a negative limit) are kept and returned by `Execute()`, so a chain never has to check each step.

## What it covers

Auth (`SignUp`, `SignIn` with a `captchaToken`, `SignOut`, `GetUser`, `Refresh`, `SetAccessToken`), table queries (filters, `In`, `Or`, text search, order, limit, `Range`, `Single`), `RPC`, `SQL` with bound values, and Storage (buckets, upload, download, list, remove, signed and public URLs). Realtime and passkeys are not in this client yet.

## Tests

```sh
go test ./...
```

The tests run against a local fake server; nothing touches a real project.
