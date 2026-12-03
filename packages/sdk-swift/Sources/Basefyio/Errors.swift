import Foundation

/// An HTTP or transport failure, with what the API said about it.
///
/// `message` is the API's `message` field when there is one (a string, or a list of validation messages joined
/// with "; "), otherwise "Request failed with status N". `status` is the HTTP status, or nil for a transport failure.
public struct BasefyioError: Error, CustomStringConvertible, Equatable {
    public let message: String
    public let status: Int?
    public let code: String?
    public let details: String?

    public init(_ message: String, status: Int? = nil, code: String? = nil, details: String? = nil) {
        self.message = message
        self.status = status
        self.code = code
        self.details = details
    }

    public var description: String {
        status.map { "BasefyioError: \(message) (status \($0))" } ?? "BasefyioError: \(message)"
    }
}
