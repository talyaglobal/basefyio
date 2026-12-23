import Foundation

public enum APIError: Error, Equatable {
    case notHTTP
    /// `code` is the stable name of the failure; `nil` when the answer does not have the API's error shape.
    /// `retryAfter` is the wait in seconds that a 429 asks for.
    case server(status: Int, code: String?, retryAfter: Int? = nil)

    /// The server no longer serves this version of the app.
    var isUpgradeRequired: Bool {
        if case .server(status: 426, _, _) = self { true } else { false }
    }
}

/// Talks to the basefyio platform API. Every request it builds carries the client header.
struct APIClient: Sendable {
    /// Sends a request. Tests replace it to avoid the network.
    typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    let baseURL: URL
    let client: ClientInfo
    let transport: Transport

    func send(_ endpoint: Endpoint, accessToken: String?) async throws -> Data {
        let (data, response) = try await transport(request(for: endpoint, accessToken: accessToken))
        guard let http = response as? HTTPURLResponse else { throw APIError.notHTTP }
        guard (200..<300).contains(http.statusCode) else {
            let body = try? JSONDecoder().decode(ErrorBody.self, from: data)
            throw APIError.server(
                status: http.statusCode, code: body?.code,
                retryAfter: http.statusCode == 429
                    ? http.value(forHTTPHeaderField: "Retry-After").flatMap { Int($0) } : nil
            )
        }
        return data
    }

    func request(for endpoint: Endpoint, accessToken: String?) -> URLRequest {
        let url = baseURL.appending(path: endpoint.path)
        var request = URLRequest(
            // An empty list would leave a question mark behind.
            url: endpoint.query.isEmpty ? url : url.appending(queryItems: endpoint.query),
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 20
        )
        request.httpMethod = endpoint.method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(client.headerValue, forHTTPHeaderField: ClientInfo.headerName)
        if let accessToken { request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization") }
        if let body = endpoint.body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }
}
