import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public typealias JSON = [String: Any]

/// Strip trailing slashes and add the `/api` prefix when it is missing: `https://api.basefyio.com` and
/// `https://api.basefyio.com/api/` both become `https://api.basefyio.com/api`.
func normalizeBaseURL(_ url: String) throws -> String {
    var base = url.trimmingCharacters(in: .whitespaces)
    while base.hasSuffix("/") { base.removeLast() }
    if base.isEmpty { throw BasefyioError("url must not be empty") }
    if !base.hasSuffix("/api") { base += "/api" }
    return base
}

/// The layer every module shares: one place decides the base URL, the headers and how a failure is reported.
final class HTTPLayer: @unchecked Sendable {
    let baseURL: String
    let apiKey: String
    let headers: [String: String]
    let session: URLSession
    var tokenProvider: () async -> String? = { nil }

    init(baseURL: String, apiKey: String, headers: [String: String], session: URLSession) {
        self.baseURL = baseURL
        self.apiKey = apiKey
        self.headers = headers
        self.session = session
    }

    struct Body {
        var json: Any?
        var data: Data?
        var contentType: String?
    }

    func send(
        _ method: String,
        _ path: String,
        query: [(String, String)] = [],
        body: Body? = nil,
        extraHeaders: [String: String] = [:],
        auth: Bool = true
    ) async throws -> (Data, HTTPURLResponse) {
        guard var comps = URLComponents(string: baseURL + path) else { throw BasefyioError("invalid url") }
        if !query.isEmpty { comps.percentEncodedQuery = query.map { encode($0.0) + "=" + encode($0.1) }.joined(separator: "&") }
        guard let url = comps.url else { throw BasefyioError("invalid url") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(apiKey, forHTTPHeaderField: "apikey")
        for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
        if let body = body {
            if let json = body.json {
                request.httpBody = try JSONSerialization.data(withJSONObject: json, options: [.fragmentsAllowed])
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            } else if let data = body.data {
                request.httpBody = data
                if let ct = body.contentType { request.setValue(ct, forHTTPHeaderField: "Content-Type") }
            }
        }
        for (k, v) in extraHeaders { request.setValue(v, forHTTPHeaderField: k) }
        if auth, let token = await tokenProvider(), !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw BasefyioError(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw BasefyioError("no HTTP response") }
        if (200..<300).contains(http.statusCode) { return (data, http) }
        throw HTTPLayer.error(from: data, status: http.statusCode)
    }

    /// Send a request and decode the JSON body (nil when there is none).
    func json(
        _ method: String, _ path: String, query: [(String, String)] = [], body: Body? = nil,
        extraHeaders: [String: String] = [:], auth: Bool = true
    ) async throws -> Any? {
        let (data, http) = try await send(method, path, query: query, body: body, extraHeaders: extraHeaders, auth: auth)
        if http.statusCode == 204 || data.isEmpty { return nil }
        guard (http.value(forHTTPHeaderField: "Content-Type") ?? "").contains("application/json") else { return nil }
        do {
            return try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        } catch {
            throw BasefyioError("cannot decode the response")
        }
    }

    static func error(from data: Data, status: Int) -> BasefyioError {
        var message = "Request failed with status \(status)"
        var code: String?
        var details: String?
        if let body = (try? JSONSerialization.jsonObject(with: data)) as? JSON {
            let raw = body["message"] ?? body["error"]
            if let list = raw as? [Any] {
                let joined = list.map { "\($0)" }.joined(separator: "; ")
                if !joined.isEmpty { message = joined }
            } else if let text = raw as? String, !text.isEmpty {
                message = text
            }
            if let c = body["code"], "\(c)" != "" { code = "\(c)" }
            if let d = body["details"], "\(d)" != "" { details = "\(d)" }
        }
        return BasefyioError(message, status: status, code: code, details: details)
    }
}

private let queryAllowed: CharacterSet = {
    var set = CharacterSet.alphanumerics
    set.insert(charactersIn: "-._~")
    return set
}()

/// Percent-encode one query component so that `+`, `&`, `=`, `,` inside a value survive.
func encode(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: queryAllowed) ?? s }

// MARK: - Raw paths (used by Functions)

extension HTTPLayer {
    /// Build a request for a raw call. Order of precedence, lowest to highest: client-wide headers, the inferred
    /// `Content-Type`, per-call headers, then the session bearer (only when the call set no `Authorization`).
    /// `apikey` is set last, so nothing can override it.
    func rawRequest(
        url: URL, method: String, headers callHeaders: [String: String],
        body: (data: Data, contentType: String)?, timeout: TimeInterval
    ) async -> URLRequest {
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        // With no body no Content-Type goes out, even a client-wide one; a per-call Content-Type is always sent.
        for (k, v) in headers where body != nil || k.lowercased() != "content-type" { request.setValue(v, forHTTPHeaderField: k) }
        if let body {
            request.httpBody = body.data
            request.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
        }
        var callerAuthorization = false
        for (k, v) in callHeaders {
            if k.lowercased() == "authorization" {
                // An empty or blank per-call Authorization is ignored: the session token is sent as usual.
                if v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
                callerAuthorization = true
            }
            request.setValue(v, forHTTPHeaderField: k)
        }
        if !callerAuthorization, let token = await tokenProvider(), !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        request.setValue(apiKey, forHTTPHeaderField: "apikey")
        return request
    }

    /// Send a request and return the answer whatever its status. Transport errors are thrown as they are.
    func sendRaw(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }

    /// Return as soon as the response headers arrive; the body follows as chunks, each piece of data exactly as
    /// URLSession delivers it (no waiting for a line end or for a buffer to fill). Failures while reading are
    /// passed through `mapError`.
    ///
    /// The request runs on a private URLSession built from a copy of this client's session configuration, with
    /// a delegate attached, because a delegate cannot be added to a session that already exists. A session the
    /// caller passed in therefore contributes its configuration (protocol classes, proxies, cookie storage,
    /// cache, timeouts) but not its own delegate or delegate queue.
    func streamRaw(
        _ request: URLRequest, mapError: @escaping @Sendable (Error) -> Error
    ) async throws -> RawStream {
        var bodyContinuation: AsyncThrowingStream<Data, Error>.Continuation!
        let chunks = AsyncThrowingStream<Data, Error> { bodyContinuation = $0 }
        let state = StreamState()
        let delegate = StreamDelegate(body: bodyContinuation, state: state, mapError: mapError)
        let streamSession = URLSession(configuration: session.configuration, delegate: delegate, delegateQueue: nil)
        let task = streamSession.dataTask(with: request)
        delegate.task = task
        bodyContinuation.onTermination = { _ in delegate.cancel() }
        let http: HTTPURLResponse = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<HTTPURLResponse, Error>) in
                delegate.install(cont)
                task.resume()
            }
        } onCancel: {
            delegate.cancel()
        }
        return RawStream(response: http, chunks: chunks, state: state, cancel: { delegate.cancel() })
    }
}

struct RawStream: Sendable {
    let response: HTTPURLResponse
    let chunks: AsyncThrowingStream<Data, Error>
    let state: StreamState
    let cancel: @Sendable () -> Void
}

/// Whether the body of a stream ended because the server finished it.
final class StreamState: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    var completed: Bool { lock.lock(); defer { lock.unlock() }; return done }
    func markCompleted() { lock.lock(); done = true; lock.unlock() }
}

/// Hands the response headers to one waiting continuation and every piece of body data to the stream.
private final class StreamDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var headers: CheckedContinuation<HTTPURLResponse, Error>?
    private var headersDone = false
    private var cancelled = false
    private let body: AsyncThrowingStream<Data, Error>.Continuation
    private let state: StreamState
    private let mapError: @Sendable (Error) -> Error
    var task: URLSessionTask?

    init(body: AsyncThrowingStream<Data, Error>.Continuation, state: StreamState, mapError: @escaping @Sendable (Error) -> Error) {
        self.body = body
        self.state = state
        self.mapError = mapError
    }

    func install(_ cont: CheckedContinuation<HTTPURLResponse, Error>) {
        lock.lock()
        let already = cancelled
        if !already { headers = cont }
        lock.unlock()
        if already { cont.resume(throwing: URLError(.cancelled)) }
    }

    func cancel() {
        lock.lock()
        cancelled = true
        lock.unlock()
        task?.cancel()
    }

    private func resumeHeaders(_ result: Result<HTTPURLResponse, Error>) {
        lock.lock()
        let cont = headers
        headers = nil
        headersDone = true
        lock.unlock()
        cont?.resume(with: result)
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
    ) {
        if let http = response as? HTTPURLResponse {
            resumeHeaders(.success(http))
            completionHandler(.allow)
        } else {
            resumeHeaders(.failure(URLError(.badServerResponse)))
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        body.yield(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error {
            resumeHeaders(.failure(error))
            body.finish(throwing: mapError(error))
        } else {
            // A 2xx-less answer with no headers cannot complete without error, so headers are already out.
            state.markCompleted()
            body.finish()
        }
        session.finishTasksAndInvalidate()
    }
}
