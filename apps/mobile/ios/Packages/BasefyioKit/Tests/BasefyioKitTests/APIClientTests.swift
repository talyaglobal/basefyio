import Foundation
import Testing
@testable import BasefyioKit

struct APIClientTests {
    private func client(_ transport: @escaping APIClient.Transport) -> APIClient {
        APIClient(
            baseURL: AppConfig.production.apiURL, client: ClientInfo(version: "0.1.0", build: "1"), transport: transport
        )
    }

    private func answer(_ status: Int, _ body: String, to request: URLRequest) -> (Data, URLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }

    @Test func requestTargetsTheStatusEndpointWithTheClientHeader() async throws {
        let api = client { request in
            #expect(request.url?.absoluteString == "https://api.basefyio.com/api/platform-status/public")
            #expect(request.httpMethod == "GET")
            #expect(request.value(forHTTPHeaderField: "X-Basefyio-Client") == "ios/0.1.0 (1)")
            #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
            return answer(200, "{}", to: request)
        }
        #expect(try await api.send(.platformStatus, accessToken: nil) == Data("{}".utf8))
    }

    @Test(arguments: [
        (503, #"{"statusCode": 503, "code": "unavailable", "message": "…"}"#, "unavailable"),
        (502, "<html></html>", nil), (500, #"{"code": 7}"#, nil), (404, "{}", nil),
    ])
    func failuresCarryTheCode(status: Int, body: String, code: String?) async {
        let api = client { answer(status, body, to: $0) }
        await #expect(throws: APIError.server(status: status, code: code)) {
            try await api.send(.platformStatus, accessToken: nil)
        }
    }
}
