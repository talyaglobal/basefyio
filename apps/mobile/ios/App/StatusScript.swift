#if DEBUG
import BasefyioKit
import Foundation

/// Scripted status answers for the UI tests, so they can show failures without cutting the network:
/// `-statusScript ok,fail` answers once and fails from then on. Not in release builds.
actor StatusScript {
    private var answers: [Substring]

    private init(_ script: String) {
        answers = script.split(separator: ",")
    }

    static func fromLaunchArguments() -> StatusScript? {
        UserDefaults.standard.string(forKey: "statusScript").map(StatusScript.init)
    }

    func next() throws -> PlatformStatus {
        let answer = answers.count > 1 ? answers.removeFirst() : answers.first
        guard answer == "ok" else { throw URLError(.notConnectedToInternet) }
        return try JSONDecoder().decode(PlatformStatus.self, from: Data(Self.payload.utf8))
    }

    private static let payload = """
    {
      "generatedAt": "2026-12-23T12:05:30.000Z",
      "overall": "degraded",
      "components": [
        {"probe": "api", "label": "API", "state": "operational", "last30d": {"availabilityPct": 99.978}},
        {"probe": "auth", "label": "Auth", "state": "degraded", "last30d": {"availabilityPct": 99.999}},
        {"probe": "storage", "label": "Storage", "state": "down", "last30d": {"availabilityPct": null}},
        {"probe": "realtime", "label": "Realtime", "state": "paused"}
      ]
    }
    """
}
#endif
