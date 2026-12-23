import Foundation

/// State of a component or of the whole platform. A value this version does not know becomes `unknown`.
public enum ServiceState: String, Sendable, Decodable, CaseIterable {
    case operational
    case degraded
    case down
    case unknown

    public init(from decoder: any Decoder) throws {
        let raw = try? decoder.singleValueContainer().decode(String.self)
        self = raw.flatMap(ServiceState.init(rawValue:)) ?? .unknown
    }
}

/// The public status payload, limited to what the app shows.
///
/// Installed apps outlive server changes, so decoding is lenient: a missing or malformed field becomes `nil` or
/// `unknown`. Only a payload with neither an overall state nor a component list is rejected.
public struct PlatformStatus: Sendable, Equatable, Decodable {
    public struct Component: Sendable, Equatable, Identifiable, Decodable {
        public let id: String
        public let label: String
        public let state: ServiceState
        /// Percentage from 0 to 100; `nil` when nothing was measured.
        public let availability30d: Double?

        private enum CodingKeys: String, CodingKey {
            case probe, label, state, last30d
        }

        private struct Window: Decodable {
            let availabilityPct: Double?
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            id = try values.decode(String.self, forKey: .probe)
            label = (try? values.decode(String.self, forKey: .label)) ?? id
            state = (try? values.decode(ServiceState.self, forKey: .state)) ?? .unknown
            availability30d = (try? values.decode(Window.self, forKey: .last30d))?.availabilityPct
        }
    }

    public let overall: ServiceState
    public let components: [Component]
    public let generatedAt: Date?

    private enum CodingKeys: String, CodingKey {
        case overall, components, generatedAt
    }

    /// Lets one malformed component be skipped instead of failing the list.
    private struct Lenient<Value: Decodable>: Decodable {
        let value: Value?

        init(from decoder: any Decoder) throws {
            value = try? Value(from: decoder)
        }
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let overall = try? values.decode(ServiceState.self, forKey: .overall)
        let components = try? values.decode([Lenient<Component>].self, forKey: .components)
        if overall == nil, components == nil {
            throw DecodingError.dataCorrupted(
                .init(codingPath: decoder.codingPath, debugDescription: "Not a platform status payload")
            )
        }
        self.overall = overall ?? .unknown
        self.components = components?.compactMap(\.value) ?? []
        generatedAt = (try? values.decode(String.self, forKey: .generatedAt)).flatMap(Self.parseDate)
    }

    private static func parseDate(_ string: String) -> Date? {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(string))
            ?? (try? Date.ISO8601FormatStyle().parse(string))
    }
}
