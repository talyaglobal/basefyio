import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import Basefyio

/// Records every request and answers with whatever the test's handler returns. Nothing touches the network.
final class MockProtocol: URLProtocol {
    static var handler: ((URLRequest, Data) -> (Int, [String: String], Data))?
    static var requests: [(request: URLRequest, body: Data)] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                body.append(buffer, count: n)
            }
            stream.close()
        }
        MockProtocol.requests.append((request, body))
        let (status, headers, data) = MockProtocol.handler?(request, body) ?? (200, [:], Data())
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

func jsonReply(_ object: Any, status: Int = 200) -> (Int, [String: String], Data) {
    (status, ["Content-Type": "application/json"], try! JSONSerialization.data(withJSONObject: object))
}

func makeClient(projectId: String? = "p1", handler: @escaping (URLRequest, Data) -> (Int, [String: String], Data)) throws -> BasefyioClient {
    MockProtocol.requests = []
    MockProtocol.handler = handler
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [MockProtocol.self]
    return try BasefyioClient(url: "https://example.test", key: "anon-key", projectId: projectId, session: URLSession(configuration: config))
}

func lastRequest() -> URLRequest { MockProtocol.requests.last!.request }
func queryItems(_ r: URLRequest) -> [String: String] {
    var out: [String: String] = [:]
    for item in URLComponents(url: r.url!, resolvingAgainstBaseURL: false)?.queryItems ?? [] { out[item.name] = item.value }
    return out
}
func bodyJSON(_ index: Int = -1) -> [String: Any] {
    let data = (index < 0 ? MockProtocol.requests.last! : MockProtocol.requests[index]).body
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
}
