package basefyio

import "fmt"

// Error is an HTTP or transport failure, with what the API said about it.
//
// Message is the API's "message" field when there is one (the platform returns
// either a string or a list of validation messages, which are joined with
// "; "), otherwise "Request failed with status N". Status is the HTTP status,
// or 0 for a transport failure. Code carries the API's error code when present,
// for example PGRST100 for a query the data API could not parse.
type Error struct {
	Message string
	Status  int
	Code    string
	Details string
}

func (e *Error) Error() string {
	if e.Status != 0 {
		return fmt.Sprintf("basefyio: %s (status %d)", e.Message, e.Status)
	}
	return "basefyio: " + e.Message
}

func newError(format string, args ...any) *Error {
	return &Error{Message: fmt.Sprintf(format, args...)}
}
