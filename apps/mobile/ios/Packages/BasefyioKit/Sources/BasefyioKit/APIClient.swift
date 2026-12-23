import Foundation

public enum APIError: Error, Equatable {
    case notHTTP
    case status(Int)
}

/// Talks to the basefyio platform API. Every request it builds carries the client header.
public struct APIClient: Sendable {
    /// Sends a request. Tests replace it to avoid the network.
    public typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    public static let productionBaseURL = URL(string: "https://api.basefyio.com/api")!

    private let baseURL: URL
    private let client: ClientInfo
    private let transport: Transport

    public init(
        client: ClientInfo,
        baseURL: URL = APIClient.productionBaseURL,
        transport: @escaping Transport = { try await URLSession.shared.data(for: $0) }
    ) {
        self.client = client
        self.baseURL = baseURL
        self.transport = transport
    }

    /// The public platform status. Needs no account.
    public func platformStatus() async throws -> PlatformStatus {
        try await get("platform-status/public")
    }

    private func get<Response: Decodable>(_ path: String) async throws -> Response {
        let (data, response) = try await transport(makeRequest(path: path))
        guard let http = response as? HTTPURLResponse else { throw APIError.notHTTP }
        guard (200..<300).contains(http.statusCode) else { throw APIError.status(http.statusCode) }
        return try JSONDecoder().decode(Response.self, from: data)
    }

    func makeRequest(path: String) -> URLRequest {
        var request = URLRequest(
            url: baseURL.appending(path: path),
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 20
        )
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(client.headerValue, forHTTPHeaderField: ClientInfo.headerName)
        return request
    }
}
