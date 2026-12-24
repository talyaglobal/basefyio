package basefyio

import (
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Row is one table row as the data API returns it.
type Row = map[string]any

// Result is what a table call returns. Count is the total number of rows that
// match the filters (before Limit) on reads, and the affected count on writes
// made with ReturningMinimal.
type Result struct {
	Rows  []Row
	Count *int
}

// Returning controls what a write sends back.
type Returning string

const (
	ReturningRepresentation Returning = "representation"
	ReturningMinimal        Returning = "minimal"
)

var filterOperators = map[string]bool{
	"eq": true, "neq": true, "gt": true, "gte": true, "lt": true, "lte": true,
	"like": true, "ilike": true, "match": true, "imatch": true, "in": true,
	"is": true, "isdistinct": true, "fts": true, "plfts": true, "phfts": true,
	"wfts": true, "cs": true, "cd": true, "ov": true, "sl": true, "sr": true,
	"nxl": true, "nxr": true, "adj": true,
}

var textSearchOp = regexp.MustCompile(`^(fts|plfts|phfts|wfts)\([A-Za-z_][A-Za-z0-9_]*\)$`)

// FormatValue renders one operand the way the data API reads it.
func FormatValue(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case bool:
		if x {
			return "true"
		}
		return "false"
	case time.Time:
		return x.Format(time.RFC3339Nano)
	case float64: // JSON numbers are float64; Sprint would send 1e+06, which an integer column refuses
		return strconv.FormatFloat(x, 'f', -1, 64)
	case float32:
		return strconv.FormatFloat(float64(x), 'f', -1, 32)
	default:
		return fmt.Sprint(v)
	}
}

// formatListItem renders one In() item, quoting it when the server would
// otherwise split or strip it. The server splits the list on commas outside
// quotes and strips a surrounding " or ' pair, so an item containing a comma,
// a parenthesis, a quote or whitespace is wrapped in the quote it does not
// itself contain.
func formatListItem(v any) (string, error) {
	s := FormatValue(v)
	if !strings.ContainsAny(s, ",()'\" \t\r\n") {
		return s, nil
	}
	if !strings.Contains(s, `"`) {
		return `"` + s + `"`, nil
	}
	if !strings.Contains(s, "'") {
		return "'" + s + "'", nil
	}
	return "", newError("In() cannot send %q: it contains both quote characters. Use SQL() for this value.", s)
}

// Query is one table operation, built fluently and sent with Execute. Build
// errors (an unknown operator, a negative limit) are kept and returned by
// Execute, so a chain never has to check each step.
//
//	res, err := bf.From("todos").Select("id,title").Eq("done", false).Order("id", false).Limit(20).Execute()
//	_, err = bf.From("todos").Insert(Row{"title": "write docs"}).Execute()
//	_, err = bf.From("todos").Update(Row{"done": true}).Eq("id", 7).Execute()
//	_, err = bf.From("todos").Delete().Eq("id", 7).Execute()
//
// The server caps limit at 1000 rows per request; page with Range or Offset.
type Query struct {
	http    *httpClient
	table   string
	op      string
	cols    string
	filters [][2]string
	order   []string
	limit   *int
	offset  *int
	single  bool
	body    any
	prefer  string
	err     error
}

func newQuery(h *httpClient, table string) *Query {
	q := &Query{http: h, table: table, op: "select", cols: "*"}
	if table == "" {
		q.err = newError("table name must be a non-empty string")
	}
	return q
}

// Select reads rows. columns is passed through verbatim, so embedded relations
// such as "id,author:users(name)" work as the data API defines them.
// After Insert, Update or Delete it does not turn the write into a read: it
// names the columns the write returns.
func (q *Query) Select(columns string) *Query {
	if q.op != "select" {
		q.prefer = "return=representation"
	}
	q.cols = strings.TrimSpace(columns)
	if q.cols == "" {
		q.cols = "*"
	}
	return q
}

// Insert inserts one row (a Row) or several ([]Row).
func (q *Query) Insert(rows any) *Query { return q.write("insert", rows) }

// Update updates the rows selected by the filters. The data API refuses an
// update without a filter.
func (q *Query) Update(values Row) *Query { return q.write("update", values) }

// Delete deletes the rows selected by the filters. The data API refuses a
// delete without a filter.
func (q *Query) Delete() *Query { return q.write("delete", nil) }

// Returning changes what a write sends back (the default is the written rows).
func (q *Query) Returning(r Returning) *Query {
	if r == ReturningRepresentation {
		q.prefer = "return=representation"
	} else {
		q.prefer = ""
	}
	return q
}

func (q *Query) write(op string, body any) *Query {
	q.op = op
	q.cols = "*"
	q.body = body
	q.prefer = "return=representation"
	return q
}

// Filter adds column=operator.value; the named operators below are shorthands.
func (q *Query) Filter(column, operator string, value any) *Query {
	if !filterOperators[operator] && !textSearchOp.MatchString(operator) {
		q.fail("unknown filter operator %q", operator)
		return q
	}
	q.filters = append(q.filters, [2]string{column, operator + "." + FormatValue(value)})
	return q
}

func (q *Query) Eq(c string, v any) *Query  { return q.Filter(c, "eq", v) }
func (q *Query) Neq(c string, v any) *Query { return q.Filter(c, "neq", v) }
func (q *Query) Gt(c string, v any) *Query  { return q.Filter(c, "gt", v) }
func (q *Query) Gte(c string, v any) *Query { return q.Filter(c, "gte", v) }
func (q *Query) Lt(c string, v any) *Query  { return q.Filter(c, "lt", v) }
func (q *Query) Lte(c string, v any) *Query { return q.Filter(c, "lte", v) }

// Like is LIKE; "*" in the pattern is a wildcard ("%" works too).
func (q *Query) Like(c, pattern string) *Query { return q.Filter(c, "like", pattern) }

// ILike is a case-insensitive LIKE.
func (q *Query) ILike(c, pattern string) *Query { return q.Filter(c, "ilike", pattern) }

// Contains is array/JSON containment (@>); pass the Postgres literal, e.g. "{a,b}".
func (q *Query) Contains(c, value string) *Query { return q.Filter(c, "cs", value) }

// IsNull adds IS NULL; use Is for TRUE/FALSE/UNKNOWN.
func (q *Query) IsNull(c string) *Query { return q.Is(c, "null") }

// Is adds IS NULL / TRUE / FALSE / UNKNOWN. value is one of those words.
func (q *Query) Is(c, value string) *Query {
	switch v := strings.ToLower(value); v {
	case "null", "true", "false", "unknown":
		q.filters = append(q.filters, [2]string{c, "is." + v})
	default:
		q.fail("Is() expects null, true, false or unknown")
	}
	return q
}

// In is column IN (…). An empty list matches no rows.
func (q *Query) In(c string, values ...any) *Query {
	items := make([]string, 0, len(values))
	for _, v := range values {
		s, err := formatListItem(v)
		if err != nil {
			q.err = err
			return q
		}
		items = append(items, s)
	}
	q.filters = append(q.filters, [2]string{c, "in.(" + strings.Join(items, ",") + ")"})
	return q
}

// Not negates one condition: column=not.operator.value.
func (q *Query) Not(c, operator string, value any) *Query {
	if !filterOperators[operator] && !textSearchOp.MatchString(operator) {
		q.fail("unknown filter operator %q", operator)
		return q
	}
	q.filters = append(q.filters, [2]string{c, "not." + operator + "." + FormatValue(value)})
	return q
}

// Or ORs a group of conditions written in the data API's own syntax, e.g.
// "status.eq.active,role.eq.admin". The group is AND-ed with the other filters.
func (q *Query) Or(conditions string) *Query {
	q.filters = append(q.filters, [2]string{"or", group(conditions)})
	return q
}

// And groups conditions the same way.
func (q *Query) And(conditions string) *Query {
	q.filters = append(q.filters, [2]string{"and", group(conditions)})
	return q
}

// TextSearch is full-text search: kind is fts, plfts, phfts or wfts; config
// names the text search configuration, e.g. "english" (may be empty).
func (q *Query) TextSearch(column, query, kind, config string) *Query {
	switch kind {
	case "fts", "plfts", "phfts", "wfts":
	default:
		q.fail("text search kind must be fts, plfts, phfts or wfts")
		return q
	}
	op := kind
	if config != "" {
		op = kind + "(" + config + ")"
	}
	q.filters = append(q.filters, [2]string{column, op + "." + query})
	return q
}

// Order sorts by column, ascending unless desc is true.
func (q *Query) Order(column string, desc bool) *Query {
	dir := "asc"
	if desc {
		dir = "desc"
	}
	q.order = append(q.order, column+"."+dir)
	return q
}

// Limit caps the number of rows returned.
func (q *Query) Limit(n int) *Query {
	if n < 0 {
		q.fail("limit must be a non-negative integer")
		return q
	}
	q.limit = &n
	return q
}

// Offset skips rows.
func (q *Query) Offset(n int) *Query {
	if n < 0 {
		q.fail("offset must be a non-negative integer")
		return q
	}
	q.offset = &n
	return q
}

// Range selects rows start to end inclusive, zero-based.
func (q *Query) Range(start, end int) *Query {
	if start < 0 || end < start {
		q.fail("range must be 0 <= start <= end")
		return q
	}
	n := end - start + 1
	q.offset, q.limit = &start, &n
	return q
}

// Single returns only the first row (Result.Rows has at most one entry).
func (q *Query) Single() *Query {
	q.single = true
	one := 1
	q.limit = &one
	return q
}

// Params is the query string as ordered key/value pairs.
func (q *Query) Params() [][2]string {
	var p [][2]string
	if q.op == "select" || q.cols != "*" {
		p = append(p, [2]string{"select", q.cols})
	}
	if q.op != "insert" {
		p = append(p, q.filters...)
	}
	if q.op == "select" {
		if len(q.order) > 0 {
			p = append(p, [2]string{"order", strings.Join(q.order, ",")})
		}
		if q.limit != nil {
			p = append(p, [2]string{"limit", strconv.Itoa(*q.limit)})
		}
		if q.offset != nil {
			p = append(p, [2]string{"offset", strconv.Itoa(*q.offset)})
		}
	}
	return p
}

// Execute sends the request.
func (q *Query) Execute() (*Result, error) {
	if q.err != nil {
		return nil, q.err
	}
	if (q.op == "update" || q.op == "delete") && (q.offset != nil || (q.limit != nil && !q.single)) {
		return nil, newError("Limit, Offset and Range do not apply to an %s: it changes every row the filters match", q.op)
	}
	vals := url.Values{}
	for _, kv := range q.Params() {
		vals.Add(kv[0], kv[1])
	}
	path := "/rest/v1/" + url.PathEscape(q.table)
	var headers map[string]string
	if q.prefer != "" {
		headers = map[string]string{"Prefer": q.prefer}
	}
	var raw any
	var err error
	switch q.op {
	case "select":
		err = q.http.doJSON(request{method: "GET", path: path, query: vals}, &raw)
	case "insert":
		err = q.http.doJSON(request{method: "POST", path: path, query: vals, json: q.body, headers: headers}, &raw)
	case "update":
		err = q.http.doJSON(request{method: "PATCH", path: path, query: vals, json: q.body, headers: headers}, &raw)
	default:
		err = q.http.doJSON(request{method: "DELETE", path: path, query: vals, headers: headers}, &raw)
	}
	if err != nil {
		return nil, err
	}
	res := &Result{}
	switch b := raw.(type) {
	case []any:
		res.Rows = toRows(b)
	case map[string]any:
		if data, ok := b["data"].([]any); ok {
			res.Rows = toRows(data)
		}
		if c, ok := b["count"].(float64); ok {
			n := int(c)
			res.Count = &n
		}
	}
	if q.single && len(res.Rows) > 1 {
		res.Rows = res.Rows[:1]
	}
	return res, nil
}

func toRows(items []any) []Row {
	rows := make([]Row, 0, len(items))
	for _, it := range items {
		if m, ok := it.(map[string]any); ok {
			rows = append(rows, m)
		}
	}
	return rows
}

func group(conditions string) string {
	c := strings.TrimSpace(conditions)
	if strings.HasPrefix(c, "(") && strings.HasSuffix(c, ")") {
		return c
	}
	return "(" + c + ")"
}

func (q *Query) fail(format string, args ...any) {
	if q.err == nil {
		q.err = newError(format, args...)
	}
}
