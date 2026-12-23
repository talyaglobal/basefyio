import Foundation
import Testing
@testable import BasefyioKit

/// SPEC.md, section 1.
struct PlatformStatusTests {
    private struct Expected: Decodable {
        struct Component: Decodable, Equatable {
            let id: String
            let label: String
            let state: String
            let availability: Double?
        }

        let overall: String
        let generatedAt: TimeInterval?
        let components: [Component]
    }

    @Test func decodesTheRecordedPayload() throws {
        let status = try Fixture.decode("platform-status", as: PlatformStatus.self)

        #expect(status.overall == .operational)
        #expect(status.generatedAt != nil)
        #expect(status.components.map(\.id) == ["api", "dashboard", "auth", "database", "storage", "realtime"])
        let api = try #require(status.components.first)
        #expect(api.label == "API")
        #expect(api.state == .operational)
        #expect(api.availability30d == 99.841)
    }

    @Test func decodingFollowsTheSharedCases() throws {
        let cases = try #require(JSONSerialization.jsonObject(with: Fixture.data("status-decoding")) as? [[String: Any]])
        #expect(!cases.isEmpty)
        for item in cases {
            let name = Comment(rawValue: item["name"] as? String ?? "?")
            let payload = try JSONSerialization.data(withJSONObject: #require(item["payload"]))
            let status = try? JSONDecoder().decode(PlatformStatus.self, from: payload)
            guard let expectedObject = item["expected"] as? [String: Any] else {
                #expect(status == nil, name)
                continue
            }
            let expected = try JSONDecoder().decode(
                Expected.self, from: JSONSerialization.data(withJSONObject: expectedObject)
            )
            #expect(status?.overall.rawValue == expected.overall, name)
            #expect(status?.generatedAt?.timeIntervalSince1970 == expected.generatedAt, name)
            #expect(status?.components.map {
                Expected.Component(id: $0.id, label: $0.label, state: $0.state.rawValue, availability: $0.availability30d)
            } == expected.components, name)
        }
    }

    @Test func rejectsWhatIsNotJSON() {
        #expect(throws: (any Error).self) {
            try JSONDecoder().decode(PlatformStatus.self, from: Data("<html></html>".utf8))
        }
    }
}
