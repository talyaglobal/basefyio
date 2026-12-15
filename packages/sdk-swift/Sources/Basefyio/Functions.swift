import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The body of a function call.
public enum FunctionBody: Sendable {
    /// Any `Encodable` value, sent as `application/json`.
    case json(any Encodable & Sendable)
    /// A string, sent as `text/plain; charset=utf-8`.
    case text(String)
    /// Raw bytes, `application/octet-stream` unless you pass another content type. (Multipart is not in v1:
    /// build it yourself and pass its `Content-Type` here or in `headers`.)
    case data(Data, contentType: String = "application/octet-stream")
}

/// The automatic view of a response body, chosen from its `Content-Type`.
public enum FunctionValue {
    /// `application/json`: the parsed value (dictionary, array or fragment).
    case json(Any)
    /// `text/*`: the body as a string.
    case text(String)
    /// Anything else, or a body that does not fit its declared type (invalid JSON, invalid UTF-8).
    case bytes(Data)
}

/// The body of a streamed call, as chunks of bytes. Ending iteration early (`break`, a thrown error), cancelling
/// the consuming task, or dropping the stream cancels the underlying request.
public struct FunctionStream: AsyncSequence, Sendable {
    public typealias Element = Data

    /// Cancels the request when the last reference goes away.
    final class Canceller: Sendable {
        let action: @Sendable () -> Void
        init(_ action: @escaping @Sendable () -> Void) { self.action = action }
        deinit { action() }
    }

    let inner: AsyncThrowingStream<Data, Error>
    let canceller: Canceller
    let state: StreamState

    public struct AsyncIterator: AsyncIteratorProtocol {
        var inner: AsyncThrowingStream<Data, Error>.AsyncIterator
        // Held for its deinit: when this iterator goes away the request is cancelled, even if the stream
        // value itself is still in scope.
        let canceller: Canceller
        let state: StreamState

        /// The next piece of the body, or nil once the server has finished it. A stream that is cut short (the
        /// task was cancelled, or the stream was cancelled underneath) throws a `.transport` `FunctionsError`
        /// instead of ending as if the body were complete.
        public mutating func next() async throws -> Data? {
            if let chunk = try await inner.next() { return chunk }
            if state.completed && !Task.isCancelled { return nil }
            throw FunctionsError(kind: .transport, message: "The stream was cancelled before its body was complete", isCancellation: true)
        }
    }

    public func makeAsyncIterator() -> AsyncIterator {
        AsyncIterator(inner: inner.makeAsyncIterator(), canceller: Canceller(canceller.action), state: state)
    }
}

/// A function's answer, whatever its status.
public struct FunctionResponse: Equatable, Sendable {
    public let status: Int
    public let headers: [String: String]
    public let data: Data

    public init(status: Int, headers: [String: String] = [:], data: Data = Data()) {
        self.status = status
        self.headers = headers
        self.data = data
    }

    /// A header by name, looked up case-insensitively.
    public func header(_ name: String) -> String? {
        let wanted = name.lowercased()
        return headers.first { $0.key.lowercased() == wanted }?.value
    }

    /// The automatic view of the body: parsed JSON for `application/json`, a string for `text/*`, bytes
    /// otherwise. The content type is matched case-insensitively and its parameters are ignored. A body that
    /// does not parse as its declared type comes back as `.bytes`.
    public var value: FunctionValue {
        let type = (header("Content-Type") ?? "").split(separator: ";", maxSplits: 1).first
            .map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        if type == "application/json", let parsed = try? json() { return .json(parsed) }
        if type.hasPrefix("text/"), let string = text { return .text(string) }
        return .bytes(data)
    }

    /// The body as UTF-8 text, or nil when it is not valid UTF-8.
    public var text: String? { String(data: data, encoding: .utf8) }

    /// Decode the body as JSON into `T`.
    public func decode<T: Decodable>(_ type: T.Type = T.self, decoder: JSONDecoder = JSONDecoder()) throws -> T {
        try decoder.decode(type, from: data)
    }

    /// The body as parsed JSON (dictionary, array or fragment).
    public func json() throws -> Any {
        try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    }
}

/// A failed function call. `kind` tells the three cases apart:
/// - `.relay`: the platform answered, not the function (`x-bf-relay-error` or `x-relay-error` is `true`).
///   `code` is an opaque machine code such as `function_not_found` or `function_timeout`; it can be nil when
///   the body was not JSON.
/// - `.http`: the function's own non-2xx answer. `response` holds status, headers and body unchanged.
/// - `.transport`: no response (network failure, timeout, cancellation; see `isCancellation`).
///
/// It is separate from `BasefyioError` so that type's initialiser and `Equatable` stay as they are;
/// `basefyioError` converts when you want one error type.
public struct FunctionsError: Error, Equatable, CustomStringConvertible, Sendable {
    public enum Kind: String, Sendable { case relay, http, transport }

    public let kind: Kind
    public let message: String
    public let code: String?
    /// The HTTP status; nil for a transport failure.
    public let status: Int?
    /// The full answer for `.relay` and `.http`; nil for `.transport`.
    public let response: FunctionResponse?
    /// True when a transport failure was caused by the calling task being cancelled.
    public let isCancellation: Bool

    public init(
        kind: Kind, message: String, code: String? = nil, status: Int? = nil,
        response: FunctionResponse? = nil, isCancellation: Bool = false
    ) {
        self.kind = kind
        self.message = message
        self.code = code
        self.status = status
        self.response = response
        self.isCancellation = isCancellation
    }

    public var basefyioError: BasefyioError { BasefyioError(message, status: status, code: code) }

    public var description: String {
        "FunctionsError(\(kind.rawValue)): \(message)" + (code.map { " [\($0)]" } ?? "") + (status.map { " (status \($0))" } ?? "")
    }
}

/// Calls to a project's Functions at `{base}/functions/v1/{name}`. No project id is needed: the key identifies
/// the project. Needs Functions to be enabled for the project.
///
/// There are no client retries (calls are not assumed idempotent).
public struct FunctionsClient: Sendable {
    /// The default timeout of `invoke`: the longest wall clock of any function.
    public static let defaultTimeout: TimeInterval = 150

    private let http: HTTPLayer

    init(_ http: HTTPLayer) { self.http = http }

    /// Call a function and return its answer. A non-2xx answer throws `FunctionsError` (`.relay` or `.http`);
    /// no answer throws `.transport`. Cancelling the task cancels the request and throws a `.transport`
    /// error with `isCancellation == true`.
    public func invoke(
        _ name: String,
        method: String = "POST",
        body: FunctionBody? = nil,
        headers: [String: String] = [:],
        query: [String: String] = [:],
        timeout: TimeInterval? = nil
    ) async throws -> FunctionResponse {
        let request = try await buildRequest(name, method, body, headers, query, timeout ?? Self.defaultTimeout)
        let data: Data
        let http: HTTPURLResponse
        do {
            (data, http) = try await self.http.sendRaw(request)
        } catch {
            throw Self.transportError(error)
        }
        let response = Self.response(http, data)
        if (200..<300).contains(http.statusCode) { return response }
        throw Self.failure(response)
    }

    /// Call a function and decode its 2xx body into `T`. Errors are as for `invoke`; a body that does not
    /// decode throws the `DecodingError`.
    public func invoke<T: Decodable>(
        _ name: String,
        as type: T.Type = T.self,
        decoder: JSONDecoder = JSONDecoder(),
        method: String = "POST",
        body: FunctionBody? = nil,
        headers: [String: String] = [:],
        query: [String: String] = [:],
        timeout: TimeInterval? = nil
    ) async throws -> T {
        let response = try await invoke(name, method: method, body: body, headers: headers, query: query, timeout: timeout)
        return try response.decode(type, decoder: decoder)
    }

    /// Call a function and read its body as it arrives (server-sent events pass through unparsed). The call
    /// returns when the response headers arrive; a non-2xx answer is read to the end and thrown as `.relay`
    /// or `.http`. A failure while reading ends the stream with a `.transport` error. Ending iteration early
    /// or cancelling the task cancels the request.
    ///
    /// Each chunk is one piece of data exactly as URLSession delivers it: the client never waits for a line
    /// feed or for a buffer to fill, and the same code runs on Apple platforms and on Linux.
    ///
    /// Apple platforms add one behaviour of their own. On macOS 15, for a loopback HTTP server and for a
    /// `URLProtocol`, and equally for a bare `URLSessionDataDelegate` that uses none of this client's code,
    /// Foundation holds the whole response (headers as well as body) when it sniffs the `Content-Type`
    /// (`text/plain`, with or without a charset, `text/html`, `application/xml`, `image/png`, or no
    /// `Content-Type` at all) until 512 bytes of body have arrived or the body ends. Until then this call does
    /// not return and `timeout` keeps running. A response sent as `text/event-stream`, `application/json`,
    /// `application/octet-stream`, `application/x-ndjson`, `text/csv` or `text/markdown`, or as `text/plain`
    /// with `X-Content-Type-Options: nosniff`, is delivered at once. No such holding was seen on Linux, and
    /// `testSmallTextPlainChunkIsNotHeldOnLinux` asserts it there. To get a short token stream piece by piece
    /// on Apple platforms, have the function answer with a type that is delivered at once, or add
    /// `X-Content-Type-Options: nosniff`.
    ///
    /// A stream that is cut short (task cancellation, connection loss) throws a `.transport` `FunctionsError`;
    /// it never ends as if the body were complete.
    ///
    /// The request runs on a private URLSession made from a copy of the client's session configuration, with a
    /// delegate attached. A session you passed to `BasefyioClient` therefore lends its configuration (protocol
    /// classes, proxies, cookies, cache) but not its own delegate or delegate queue.
    /// `timeout` (default 150 s) covers the wait for the response headers only; once they have arrived the body
    /// may stay silent for as long as it likes.
    public func stream(
        _ name: String,
        method: String = "POST",
        body: FunctionBody? = nil,
        headers: [String: String] = [:],
        query: [String: String] = [:],
        timeout: TimeInterval? = nil
    ) async throws -> FunctionStream {
        // The URLSession request timeout is an idle timeout over the whole body, so it is set very high and the
        // wait for headers is raced against our own timer below.
        let request = try await buildRequest(name, method, body, headers, query, Self.streamIdleTimeout)
        let headerTimeout = timeout ?? Self.defaultTimeout
        let raw: RawStream
        do {
            raw = try await withHeaderTimeout(headerTimeout) {
                try await self.http.streamRaw(request, mapError: { Self.transportError($0) })
            }
        } catch {
            throw Self.transportError(error)
        }
        let body = FunctionStream(inner: raw.chunks, canceller: .init(raw.cancel), state: raw.state)
        if (200..<300).contains(raw.response.statusCode) { return body }
        var data = Data()
        do {
            for try await chunk in body { data.append(chunk) }
        } catch {
            throw Self.transportError(error)
        }
        throw Self.failure(Self.response(raw.response, data))
    }

    // MARK: - Internals

    /// Effectively no URLSession idle timeout for a stream body (10 years).
    private static let streamIdleTimeout: TimeInterval = 10 * 365 * 24 * 3600

    private func withHeaderTimeout<T: Sendable>(
        _ seconds: TimeInterval, _ work: @escaping @Sendable () async throws -> T
    ) async throws -> T {
        try await withThrowingTaskGroup(of: T?.self) { group in
            group.addTask { try await work() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(max(seconds, 0) * 1_000_000_000))
                return nil
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw URLError(.timedOut) }
            if let value = first { return value }
            group.cancelAll()
            // Let the cancelled request unwind (it stops the URLSession task) before reporting the timeout.
            _ = try? await group.next()
            throw URLError(.timedOut)
        }
    }

    private func buildRequest(
        _ name: String, _ method: String, _ body: FunctionBody?, _ headers: [String: String],
        _ query: [String: String], _ timeout: TimeInterval
    ) async throws -> URLRequest {
        let segments = name.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if name.isEmpty || name.contains("?") || name.contains("#")
            || segments.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) {
            throw BasefyioError("invalid function name \"\(name)\": use name or name/sub/path with no empty, '.' or '..' segment and no '?' or '#'")
        }
        // A method or header that could split the request line or a header (CR, LF, NUL, a space in a
        // method) is a programming error, raised before any request like an invalid name.
        guard Self.isToken(method) else {
            throw BasefyioError("invalid method \"\(method)\": use an HTTP method name such as POST or GET")
        }
        for (key, value) in headers {
            guard Self.isToken(key) else { throw BasefyioError("invalid header name \"\(key)\"") }
            guard !value.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\0" }) else {
                throw BasefyioError("invalid value for header \"\(key)\": it contains a line break or NUL")
            }
        }
        var path = http.baseURL + "/functions/v1/" + segments.map(encode).joined(separator: "/")
        if !query.isEmpty {
            path += "?" + query.sorted { $0.key < $1.key }.map { encode($0.key) + "=" + encode($0.value) }.joined(separator: "&")
        }
        guard let url = URL(string: path) else { throw BasefyioError("invalid url") }
        var encoded: (data: Data, contentType: String)?
        switch body {
        case .none: encoded = nil
        case .json(let value)?: encoded = (try JSONEncoder().encode(value), "application/json")
        case .text(let text)?: encoded = (Data(text.utf8), "text/plain; charset=utf-8")
        case .data(let data, let contentType)?: encoded = (data, contentType)
        }
        return await http.rawRequest(url: url, method: method.uppercased(), headers: headers, body: encoded, timeout: timeout)
    }

    /// An RFC 9110 token: what a method or a header name may consist of.
    static func isToken(_ s: String) -> Bool {
        guard !s.isEmpty else { return false }
        let extra: Set<Character> = ["!", "#", "$", "%", "&", "'", "*", "+", "-", ".", "^", "_", "`", "|", "~"]
        return s.allSatisfy { ch in
            guard ch.isASCII, let v = ch.asciiValue else { return false }
            return (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || extra.contains(ch)
        }
    }

    private static func response(_ http: HTTPURLResponse, _ data: Data) -> FunctionResponse {
        var headers: [String: String] = [:]
        for (k, v) in http.allHeaderFields { headers["\(k)"] = "\(v)" }
        return FunctionResponse(status: http.statusCode, headers: headers, data: data)
    }

    private static func failure(_ response: FunctionResponse) -> FunctionsError {
        let isRelay = ["x-bf-relay-error", "x-relay-error"].contains {
            response.header($0)?.trimmingCharacters(in: .whitespaces).lowercased() == "true"
        }
        let parsed = HTTPLayer.error(from: response.data, status: response.status)
        if isRelay {
            let body = (try? JSONSerialization.jsonObject(with: response.data)) as? JSON
            let message = (body?["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                ?? "Function relay error (status \(response.status))"
            return FunctionsError(kind: .relay, message: message, code: Self.relayCode(body?["code"]), status: response.status, response: response)
        }
        return FunctionsError(kind: .http, message: parsed.message, code: parsed.code, status: response.status, response: response)
    }

    /// A missing or null `code` is nil, a string stays as it is, a number becomes its string form.
    private static func relayCode(_ value: Any?) -> String? {
        switch value {
        case let string as String: return string
        case let number as NSNumber: return "\(number)"
        default: return nil
        }
    }

    static func transportError(_ error: Error) -> FunctionsError {
        if let already = error as? FunctionsError { return already }
        let cancelled = error is CancellationError || (error as? URLError)?.code == .cancelled || Task.isCancelled
        return FunctionsError(kind: .transport, message: error.localizedDescription, isCancellation: cancelled)
    }
}
