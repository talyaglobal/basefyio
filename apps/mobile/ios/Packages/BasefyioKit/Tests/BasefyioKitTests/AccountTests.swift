import Foundation
import Testing
@testable import BasefyioKit

/// SPEC.md, section 9.
struct AccountTests {
    @Test func readsTheSharedCases() throws {
        let cases = try #require(
            JSONSerialization.jsonObject(with: Fixture.data("bootstrap-decoding")) as? [[String: Any]]
        )
        #expect(!cases.isEmpty)
        for item in cases {
            let name = Comment(rawValue: item["name"] as? String ?? "?")
            let payload = try JSONSerialization.data(withJSONObject: #require(item["payload"]))
            let account = try? JSONDecoder().decode(Account.self, from: payload)
            guard let expected = item["expected"] as? [String: Any] else {
                #expect(account == nil, name)
                continue
            }
            #expect(account?.email == expected["email"] as? String, name)
            #expect(account?.name == expected["name"] as? String, name)
            #expect(account?.teams.map { [$0.id, $0.name, $0.role.rawValue] } == expected["teams"] as? [[String]], name)
            #expect(account?.features.sorted() == expected["features"] as? [String], name)
        }
    }

    @Test func readsTheAnswerOfTheContract() throws {
        let account = try Fixture.decode("api/bootstrap", as: Account.self)
        #expect(account.name == "Ada Example")
        #expect(account.teams.map(\.role) == [.owner, .member])
        #expect(account.features == ["mobileIncidents"])
        #expect(account.minimumVersion == "0.0.0")
    }
}
