import Foundation
import Testing
@testable import BasefyioKit

struct PlatformStatusTests {
    private func decode(_ json: String) throws -> PlatformStatus {
        try JSONDecoder().decode(PlatformStatus.self, from: Data(json.utf8))
    }

    @Test func decodesTheRecordedPayload() throws {
        let url = try #require(
            Bundle.module.url(forResource: "platform-status", withExtension: "json", subdirectory: "Fixtures")
        )
        let status = try JSONDecoder().decode(PlatformStatus.self, from: Data(contentsOf: url))

        #expect(status.overall == .operational)
        #expect(status.generatedAt != nil)
        #expect(status.components.map(\.id) == ["api", "dashboard", "auth", "database", "storage", "realtime"])
        let api = try #require(status.components.first)
        #expect(api.label == "API")
        #expect(api.state == .operational)
        #expect(api.availability30d == 99.841)
    }

    @Test func unknownStatesAndMissingFieldsDoNotFail() throws {
        let status = try decode("""
        {
          "overall": "on_fire",
          "components": [
            {"probe": "api"},
            {"probe": "auth", "label": "Auth", "state": 7, "last30d": {"availabilityPct": null}},
            {"label": "No identifier"},
            "not an object",
            {"probe": "storage", "label": "Storage", "state": "down", "last30d": {"availabilityPct": 98}}
          ]
        }
        """)

        #expect(status.overall == .unknown)
        #expect(status.generatedAt == nil)
        #expect(status.components.map(\.label) == ["api", "Auth", "Storage"])
        #expect(status.components.map(\.state) == [.unknown, .unknown, .down])
        #expect(status.components.map(\.availability30d) == [nil, nil, 98])
    }

    @Test(arguments: ["{}", "[]", "<html></html>", #"{"error": "nope"}"#])
    func rejectsWhatIsNotAStatus(body: String) {
        #expect(throws: (any Error).self) { try decode(body) }
    }

    @Test func parsesDatesWithAndWithoutFractions() throws {
        let plain = try decode(#"{"overall": "operational", "generatedAt": "2026-12-23T12:00:00Z"}"#)
        let fractional = try decode(#"{"overall": "operational", "generatedAt": "2026-12-23T12:00:00.000Z"}"#)
        #expect(plain.generatedAt != nil)
        #expect(plain.generatedAt == fractional.generatedAt)
    }

    @Test(arguments: [(99.841, "99.84%"), (99.82, "99.82%"), (99.999, "99.99%"), (100, "100%"), (99.5, "99.5%")])
    func formatsAvailability(value: Double, expected: String) {
        #expect(AvailabilityFormat.string(value, locale: Locale(identifier: "en_US")) == expected)
    }
}
