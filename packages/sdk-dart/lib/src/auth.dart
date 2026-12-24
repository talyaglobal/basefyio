import 'errors.dart';
import 'http.dart';

/// What the sign-up, sign-in and refresh routes return.
class Tokens {
  Tokens(this.raw);
  final Map<String, dynamic> raw;
  String get accessToken => '${raw['accessToken']}';
  String get refreshToken => '${raw['refreshToken'] ?? ''}';
  int get expiresIn =>
      (raw['expiresIn'] is num) ? (raw['expiresIn'] as num).toInt() : 300;
  String? get userId => raw['userId'] as String?;
}

/// The signed-in user's state kept on the client.
class Session {
  Session(
      {required this.accessToken,
      required this.refreshToken,
      required this.expiresAt,
      this.userId});
  String accessToken;
  final String refreshToken;

  /// Null when no expiry is known (a token set with [AuthClient.setAccessToken]); it is never refreshed.
  final DateTime? expiresAt;
  final String? userId;
}

/// Signs users up and in and keeps their session on the client. After [signIn] every request carries
/// `Authorization: Bearer <token>` beside the project key, so the data API runs as that user. With
/// auto refresh (the default) a token about to expire is refreshed right before it is used.
class AuthClient {
  AuthClient(this._http, {this.autoRefresh = true, DateTime Function()? clock})
      : _now = clock ?? DateTime.now;

  final HttpLayer _http;
  final bool autoRefresh;
  final DateTime Function() _now;
  Session? _session;
  Future<Tokens>? _refreshCall;
  String? _refreshCallToken;

  Session? get session => _session;

  Future<Tokens> signUp(String email, String password,
      {String? firstName, String? lastName, String? captchaToken}) {
    return _tokenCall('/rest/v1/auth/signup', {
      'email': email,
      'password': password,
      if (firstName != null) 'firstName': firstName,
      if (lastName != null) 'lastName': lastName,
      if (captchaToken != null) 'captchaToken': captchaToken,
    });
  }

  /// [captchaToken] is only needed when the project turned on bot protection.
  Future<Tokens> signIn(String email, String password, {String? captchaToken}) {
    return _tokenCall('/rest/v1/auth/signin', {
      'email': email,
      'password': password,
      if (captchaToken != null) 'captchaToken': captchaToken,
    });
  }

  /// Forget the session on this client. There is no server-side session to end.
  void signOut() => _session = null;

  Future<Map<String, dynamic>> getUser() async {
    if (_session == null) throw BasefyioException('Not signed in');
    final data = await _http.json('GET', '/rest/v1/auth/me');
    return (data as Map).cast<String, dynamic>();
  }

  /// Exchange the refresh token for new tokens. A refusal of the token (400 or 401) ends the
  /// session; any other failure (no connection, 429, 5xx) keeps it so the caller can retry.
  /// Calls made while a refresh is under way share it.
  Future<Tokens> refresh() async {
    final s = _session;
    if (s == null || s.refreshToken.isEmpty)
      throw BasefyioException('No refresh token available');
    final running = _refreshCall;
    if (running != null && _refreshCallToken == s.refreshToken) return running;
    final call = _refresh(s);
    _refreshCall = call;
    _refreshCallToken = s.refreshToken;
    try {
      return await call;
    } finally {
      if (identical(_refreshCall, call)) _refreshCall = null;
    }
  }

  Future<Tokens> _refresh(Session s) async {
    try {
      final data = await _http.json('POST', '/rest/v1/auth/refresh',
          json: {'refreshToken': s.refreshToken}, auth: false);
      // Signed out, or somebody else signed in, while the request was under way.
      if (_session?.refreshToken != s.refreshToken) {
        throw BasefyioException('The session has ended');
      }
      final tokens = Tokens((data as Map).cast<String, dynamic>());
      _setSession(tokens);
      return tokens;
    } on BasefyioException catch (e) {
      if ((e.status == 400 || e.status == 401) &&
          _session?.refreshToken == s.refreshToken) {
        _session = null;
      }
      rethrow;
    }
  }

  /// Use an access token obtained elsewhere. No expiry is known, so it is never refreshed.
  /// It replaces the current session, whose refresh token belongs to another sign-in.
  void setAccessToken(String token) {
    _session = Session(accessToken: token, refreshToken: '', expiresAt: null);
  }

  /// The token to send with the next request, refreshing it first when it is about to expire.
  Future<String?> bearer() async {
    final s = _session;
    if (s != null &&
        autoRefresh &&
        s.refreshToken.isNotEmpty &&
        s.expiresAt != null &&
        !_now().isBefore(s.expiresAt!.subtract(const Duration(seconds: 30)))) {
      try {
        await refresh();
      } on BasefyioException {
        // the caller sees the real failure on its own request
      }
    }
    return _session?.accessToken;
  }

  Future<Tokens> _tokenCall(String path, Map<String, Object?> body) async {
    final data = await _http.json('POST', path, json: body, auth: false);
    final tokens = Tokens((data as Map).cast<String, dynamic>());
    _setSession(tokens);
    return tokens;
  }

  void _setSession(Tokens t) {
    if (t.accessToken.isEmpty || t.accessToken == 'null') return;
    _session = Session(
      accessToken: t.accessToken,
      refreshToken: t.refreshToken,
      expiresAt: _now().add(Duration(seconds: t.expiresIn)),
      userId: t.userId,
    );
  }
}
