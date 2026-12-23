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
/// Installed apps outlive server changes, so decoding is lenient; the rules are in `apps/mobile/SPEC.md`, section 1.
public struct PlatformStatus: Sendable, Equatable, Decodable {
    public struct Day: Sendable, Equatable, Decodable {
        /// `2026-12-23`, in UTC.
        public let day: String
        /// `nil` when nothing was measured.
        public let availabilityPct: Double?
    }

    public struct Component: Sendable, Equatable, Identifiable, Decodable {
        public let id: String
        public let label: String
        public let state: ServiceState
        /// Percentage from 0 to 100; `nil` when nothing was measured.
        public let availability30d: Double?
        /// One entry per day, oldest first.
        public let days: [Day]

        private enum CodingKeys: String, CodingKey {
            case probe, label, state, last30d, days
        }

        private struct Window: Decodable {
            let availabilityPct: Double?
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            id = try values.decode(String.self, forKey: .probe)
            let label = (try? values.decode(String.self, forKey: .label)) ?? ""
            self.label = label.allSatisfy(\.isWhitespace) ? id : label
            state = (try? values.decode(ServiceState.self, forKey: .state)) ?? .unknown
            availability30d = (try? values.decode(Window.self, forKey: .last30d))?.availabilityPct
            days = (try? values.decode([Lenient<Day>].self, forKey: .days))?.compactMap(\.value) ?? []
        }
    }

    public let overall: ServiceState
    public let components: [Component]
    public let generatedAt: Date?

    private enum CodingKeys: String, CodingKey {
        case overall, components, generatedAt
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
        generatedAt = (try? values.decode(String.self, forKey: .generatedAt))
            .flatMap(APIDate.parse)
    }
}
