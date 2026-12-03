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
