/// An HTTP or transport failure, with what the API said about it.
///
/// [message] is the API's `message` field when there is one (a string, or a list of validation
/// messages joined with "; "), otherwise "Request failed with status N". [status] is the HTTP status,
/// or null for a transport failure. [code] carries the API's error code when present.
class BasefyioException implements Exception {
  BasefyioException(this.message, {this.status, this.code, this.details});

  final String message;
  final int? status;
  final String? code;
  final String? details;

  @override
  String toString() =>
      'BasefyioException: $message${status != null ? ' (status $status)' : ''}';
}
