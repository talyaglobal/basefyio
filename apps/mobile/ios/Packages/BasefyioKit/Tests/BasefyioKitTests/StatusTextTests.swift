import Foundation
import Testing
@testable import BasefyioKit

/// SPEC.md, sections 2 to 4.
struct StatusTextTests {
    private struct Overall: Decodable {
        let server: String?
        let state: String
        let key: String
        let text: String
    }

    @Test func overallLineFollowsTheServerState() throws {
        let cases = try Fixture.decode("overall", as: [Overall].self)
        #expect(!cases.isEmpty)
        for item in cases {
            let body = try JSONEncoder().encode(["overall": item.server, "components": nil])
            let payload = String(decoding: body, as: UTF8.self).replacing(#""components":null"#, with: #""components":[]"#)
            let status = try JSONDecoder().decode(PlatformStatus.self, from: Data(payload.utf8))
            #expect(status.overall.rawValue == item.state)
            #expect(status.overall.overallTitle.key == item.key)
            #expect(String(localized: status.overall.overallTitle) == item.text)
        }
    }

    @Test func availabilityIsRoundedDown() throws {
        let cases = try #require(JSONSerialization.jsonObject(with: Fixture.data("availability")) as? [[String: Any]])
        #expect(!cases.isEmpty)
        for item in cases {
            for locale in ["en-US", "tr-TR"] {
                let text = StatusText.availability(item["percent"] as? Double, locale: Locale(identifier: locale))
                #expect(text == item[locale] as? String)
            }
        }
    }

    private struct UpdatedTime: Decodable {
        let generatedAt: String
        let locale: String
        let timeZone: String
        let expected: String
    }

    @Test func timeFollowsLocaleAndTimeZone() throws {
        let cases = try Fixture.decode("updated-time", as: [UpdatedTime].self)
        #expect(!cases.isEmpty)
        for item in cases {
            let body = Data(#"{"overall": "operational", "generatedAt": "\#(item.generatedAt)"}"#.utf8)
            let date = try #require(try JSONDecoder().decode(PlatformStatus.self, from: body).generatedAt)
            let text = StatusText.time(
                date, locale: Locale(identifier: item.locale), timeZone: try #require(TimeZone(identifier: item.timeZone))
            )
            // The space before AM and PM is a narrow no-break space.
            #expect(text.replacing("\u{202F}", with: " ") == item.expected)
        }
    }

    @Test func screenReadersHearOneSentencePerComponent() throws {
        let body = Data(#"""
        {"components": [
          {"probe": "api", "label": "API", "state": "operational", "last30d": {"availabilityPct": 99.978}},
          {"probe": "auth", "label": "Auth", "state": "down"}
        ]}
        """#.utf8)
        let components = try JSONDecoder().decode(PlatformStatus.self, from: body).components
        #expect(components.map { String(localized: StatusText.description(of: $0)) } == [
            "API: Operational. 30-day availability: \(StatusText.availability(99.978)).",
            "Auth: Down. 30-day availability: no data.",
        ])
    }
}
