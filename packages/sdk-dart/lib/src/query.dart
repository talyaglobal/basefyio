import 'errors.dart';
import 'http.dart';

/// What a table call returns. [count] is the total number of rows that match the filters (before limit)
/// on reads.
class QueryResult {
  QueryResult(this.rows, this.count);
  final List<Map<String, dynamic>> rows;
  final int? count;
}

const _filterOperators = {
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'like',
  'ilike',
  'match',
  'imatch',
  'in',
  'is',
  'isdistinct',
  'fts',
  'plfts',
  'phfts',
  'wfts',
  'cs',
  'cd',
  'ov',
  'sl',
  'sr',
  'nxl',
  'nxr',
  'adj',
};
final _textSearchOp =
    RegExp(r'^(fts|plfts|phfts|wfts)\([A-Za-z_][A-Za-z0-9_]*\)$');

/// Render one operand the way the data API reads it.
String formatValue(Object? v) {
  if (v == null) return 'null';
  if (v is DateTime) return _formatDateTime(v);
  return '$v';
}

/// ISO 8601 with the offset of a local time: without it the server reads the time as UTC.
String _formatDateTime(DateTime v) {
  final s = v.toIso8601String();
  if (v.isUtc) return s;
  final offset = v.timeZoneOffset;
  final minutes = offset.inMinutes.abs();
  String two(int n) => n.toString().padLeft(2, '0');
  return '$s${offset.isNegative ? '-' : '+'}${two(minutes ~/ 60)}:${two(minutes % 60)}';
}

String _formatListItem(Object? v) {
  final s = formatValue(v);
  if (!RegExp('[,()\'" \t\r\n]').hasMatch(s)) return s;
  if (!s.contains('"')) return '"$s"';
  if (!s.contains("'")) return "'$s'";
  throw BasefyioException(
      'in_() cannot send "$s": it contains both quote characters. Use sql() for this value.');
}

String _checkOperator(String op) {
  if (_filterOperators.contains(op) || _textSearchOp.hasMatch(op)) return op;
  throw ArgumentError('Unknown filter operator "$op"');
}

/// One table operation, built fluently and sent with [execute].
///
/// ```dart
/// final res = await bf.from('todos').select('id,title').eq('done', false).order('id').limit(20).execute();
/// await bf.from('todos').insert({'title': 'write docs'}).execute();
/// await bf.from('todos').update({'done': true}).eq('id', 7).execute();
/// await bf.from('todos').delete().eq('id', 7).execute();
/// ```
///
/// The server caps `limit` at 1000 rows per request; page with [range] or [offset].
class QueryBuilder {
  QueryBuilder(this._http, this._table) {
    if (_table.isEmpty)
      throw ArgumentError('table name must be a non-empty string');
  }

  final HttpLayer _http;
  final String _table;
  String _op = 'select';
  String _select = '*';
  final List<MapEntry<String, String>> _filters = [];
  final List<String> _order = [];
  int? _limit;
  int? _offset;
  bool _single = false;
  Object? _body;
  String? _prefer;

  /// Read rows. After [insert], [update] or [delete] it does not turn the write into a read: it names the
  /// columns the write returns.
  QueryBuilder select([String columns = '*']) {
    _select = columns.trim().isEmpty ? '*' : columns.trim();
    if (_op != 'select') _prefer = 'return=representation';
    return this;
  }

  /// Insert one row (a map) or several (a list of maps).
  QueryBuilder insert(Object rows, {bool returning = true}) {
    _op = 'insert';
    _select = '*';
    _body = rows;
    _prefer = returning ? 'return=representation' : null;
    return this;
  }

  /// Update the rows selected by the filters. The data API refuses an update without a filter.
  QueryBuilder update(Map<String, Object?> values, {bool returning = true}) {
    _op = 'update';
    _select = '*';
    _body = values;
    _prefer = returning ? 'return=representation' : null;
    return this;
  }

  /// Delete the rows selected by the filters. The data API refuses a delete without a filter.
  QueryBuilder delete({bool returning = true}) {
    _op = 'delete';
    _select = '*';
    _prefer = returning ? 'return=representation' : null;
    return this;
  }

  QueryBuilder filter(String column, String operator, Object? value) {
    _filters.add(
        MapEntry(column, '${_checkOperator(operator)}.${formatValue(value)}'));
    return this;
  }

  QueryBuilder eq(String c, Object? v) => filter(c, 'eq', v);
  QueryBuilder neq(String c, Object? v) => filter(c, 'neq', v);
  QueryBuilder gt(String c, Object? v) => filter(c, 'gt', v);
  QueryBuilder gte(String c, Object? v) => filter(c, 'gte', v);
  QueryBuilder lt(String c, Object? v) => filter(c, 'lt', v);
  QueryBuilder lte(String c, Object? v) => filter(c, 'lte', v);

  /// `LIKE`; `*` in the pattern is a wildcard (`%` works too).
  QueryBuilder like(String c, String pattern) => filter(c, 'like', pattern);
  QueryBuilder ilike(String c, String pattern) => filter(c, 'ilike', pattern);

  /// Array/JSON containment (`@>`); pass the Postgres literal, e.g. `{a,b}`.
  QueryBuilder contains(String c, String value) => filter(c, 'cs', value);

  /// `IS NULL` / `IS TRUE` / `IS FALSE` / `IS UNKNOWN`: [value] is null, a bool or the string 'unknown'.
  QueryBuilder isValue(String c, Object? value) {
    final operand = switch (value) {
      null => 'null',
      true => 'true',
      false => 'false',
      'unknown' => 'unknown',
      _ => throw ArgumentError("isValue() expects null, a bool or 'unknown'"),
    };
    _filters.add(MapEntry(c, 'is.$operand'));
    return this;
  }

  /// `column IN (…)`. An empty list matches no rows.
  QueryBuilder inList(String c, Iterable<Object?> values) {
    _filters.add(MapEntry(c, 'in.(${values.map(_formatListItem).join(',')})'));
    return this;
  }

  /// Negate one condition: `column=not.operator.value`.
  QueryBuilder not(String c, String operator, Object? value) {
    _filters.add(
        MapEntry(c, 'not.${_checkOperator(operator)}.${formatValue(value)}'));
    return this;
  }

  /// OR a group of conditions in the data API's own syntax, e.g. `status.eq.active,role.eq.admin`.
  QueryBuilder or(String conditions) {
    _filters.add(MapEntry('or', _group(conditions)));
    return this;
  }

  QueryBuilder and(String conditions) {
    _filters.add(MapEntry('and', _group(conditions)));
    return this;
  }

  /// Full-text search: [type] is fts, plfts, phfts or wfts; [config] names the text search configuration.
  QueryBuilder textSearch(String c, String query,
      {String type = 'fts', String? config}) {
    if (!const {'fts', 'plfts', 'phfts', 'wfts'}.contains(type)) {
      throw ArgumentError('text search type must be fts, plfts, phfts or wfts');
    }
    _filters
        .add(MapEntry(c, '${config != null ? '$type($config)' : type}.$query'));
    return this;
  }

  QueryBuilder order(String column, {bool descending = false}) {
    _order.add('$column.${descending ? 'desc' : 'asc'}');
    return this;
  }

  QueryBuilder limit(int count) {
    if (count < 0) throw ArgumentError('limit must be a non-negative integer');
    _limit = count;
    return this;
  }

  QueryBuilder offset(int count) {
    if (count < 0) throw ArgumentError('offset must be a non-negative integer');
    _offset = count;
    return this;
  }

  /// Rows [start] to [end] inclusive, zero-based.
  QueryBuilder range(int start, int end) {
    if (start < 0 || end < start)
      throw ArgumentError('range must be 0 <= start <= end');
    _offset = start;
    _limit = end - start + 1;
    return this;
  }

  /// Return only the first row.
  QueryBuilder single() {
    _single = true;
    _limit = 1;
    return this;
  }

  /// The query string as (key, value) pairs, in the order they are sent.
  List<MapEntry<String, String>> toParams() {
    final out = <MapEntry<String, String>>[];
    if (_op == 'select' || _select != '*') {
      out.add(MapEntry('select', _select));
    }
    if (_op != 'insert') out.addAll(_filters);
    if (_op == 'select') {
      if (_order.isNotEmpty) out.add(MapEntry('order', _order.join(',')));
      if (_limit != null) out.add(MapEntry('limit', '$_limit'));
      if (_offset != null) out.add(MapEntry('offset', '$_offset'));
    }
    return out;
  }

  Future<QueryResult> execute() async {
    final path = '/rest/v1/${Uri.encodeComponent(_table)}';
    if ((_op == 'update' || _op == 'delete') &&
        (_offset != null || (_limit != null && !_single))) {
      throw BasefyioException(
          'limit, offset and range do not apply to $_op(): it changes every row the filters match');
    }
    // A key can occur more than once: two filters on one column are both sent.
    final query = <String, List<String>>{};
    for (final e in toParams()) {
      (query[e.key] ??= []).add(e.value);
    }
    final headers = _prefer != null ? {'Prefer': _prefer!} : null;
    final Object? raw;
    switch (_op) {
      case 'select':
        raw = await _http.json('GET', path, query: query);
      case 'insert':
        raw = await _http.json('POST', path,
            query: query, json: _body, extraHeaders: headers);
      case 'update':
        raw = await _http.json('PATCH', path,
            query: query, json: _body, extraHeaders: headers);
      default:
        raw = await _http.json('DELETE', path,
            query: query, extraHeaders: headers);
    }
    var rows = <Map<String, dynamic>>[];
    int? count;
    if (raw is List) {
      rows =
          raw.whereType<Map>().map((m) => m.cast<String, dynamic>()).toList();
    } else if (raw is Map) {
      final data = raw['data'];
      if (data is List)
        rows = data
            .whereType<Map>()
            .map((m) => m.cast<String, dynamic>())
            .toList();
      final c = raw['count'];
      if (c is num) count = c.toInt();
    }
    if (_single && rows.length > 1) rows = rows.sublist(0, 1);
    return QueryResult(rows, count);
  }
}

String _group(String conditions) {
  final c = conditions.trim();
  return c.startsWith('(') && c.endsWith(')') ? c : '($c)';
}
