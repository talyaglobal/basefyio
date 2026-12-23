import Foundation
import Testing
@testable import BasefyioKit

struct APIClientTests {
    private let info = ClientInfo(version: "0.1.0", build: "1")

    private func client(status: Int, body: String) -> APIClient {
        APIClient(client: info) { request in
            let response = HTTPURLResponse(
                url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil
            )!
            return (Data(body.utf8), response)
        }
    }

    @Test func requestTargetsTheStatusEndpointWithTheClientHeader() async throws {
        let api = APIClient(client: info) { request in
            #expect(request.url?.absoluteString == "https://api.basefyio.com/api/platform-status/public")
            #expect(request.httpMethod == "GET")
            #expect(request.value(forHTTPHeaderField: "X-Basefyio-Client") == "ios/0.1.0 (1)")
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (Data(#"{"overall": "degraded"}"#.utf8), response)
        }
        #expect(try await api.platformStatus().overall == .degraded)
    }

    @Test func serverErrorsAreThrown() async {
        await #expect(throws: APIError.status(503)) {
            try await client(status: 503, body: "{}").platformStatus()
        }
    }
}
