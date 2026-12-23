import Foundation

// Paths and shapes of the mobile API, all in this file. Written by hand until the client is generated from the
// contract. The rules for reading an account are in `apps/mobile/SPEC.md`, section 9; home and projects are in `Workspace.swift`.

/// One route with what it sends.
struct Endpoint: Sendable {
    let method: String
    let path: String
    var query: [URLQueryItem] = []
    var body: Data?

    static let platformStatus = Endpoint(method: "GET", path: "platform-status/public")
    static let bootstrap = Endpoint(method: "GET", path: "mobile/v1/bootstrap")

    static func startSignIn(_ body: StartSignInBody) throws -> Endpoint {
        Endpoint(method: "POST", path: "auth/mobile/start", body: try JSONEncoder().encode(body))
    }

    static func exchange(_ body: ExchangeBody) throws -> Endpoint {
        Endpoint(method: "POST", path: "auth/mobile/exchange", body: try JSONEncoder().encode(body))
    }

    static func refresh(_ refreshToken: String) throws -> Endpoint {
        Endpoint(method: "POST", path: "auth/refresh", body: try JSONEncoder().encode(["refreshToken": refreshToken]))
    }

    static func home(teamID: String) -> Endpoint {
        Endpoint(method: "GET", path: "mobile/v1/home", query: [URLQueryItem(name: "teamId", value: teamID)])
    }

    static func projects(teamID: String) -> Endpoint {
        Endpoint(method: "GET", path: "mobile/v1/projects", query: [URLQueryItem(name: "teamId", value: teamID)])
    }

    static func project(id: String) -> Endpoint {
        Endpoint(method: "GET", path: "mobile/v1/projects/\(id)")
    }

    static func signOut(deviceID: String) -> Endpoint {
        Endpoint(method: "DELETE", path: "mobile/v1/devices/\(deviceID)")
    }
}

/// Codes the app reacts to. Any other code is a failure like any other.
enum ErrorCode {
    static let rateLimited = "rate_limited"
    static let unavailable = "unavailable"
    static let deviceNotFound = "device_not_found"
}

/// The shape of every failure, limited to what the app reads.
struct ErrorBody: Decodable {
    let code: String?
}

struct StartSignInBody: Encodable {
    let nonce: String
    let platform: String
    let deviceName: String
    let appVersion: String
}

struct StartedSignIn: Decodable {
    let authorizeUrl: URL
}

struct ExchangeBody: Encodable {
    struct Device: Encodable {
        /// The id of an earlier sign-in on this device, so it is not listed twice.
        let id: String?
        let model: String?
        let osVersion: String?
        let locale: String?
        let timezone: String?
    }

    let code: String
    let nonce: String
    let device: Device
}

struct DeviceSession: Decodable {
    let deviceId: String
    let accessToken: String
    let refreshToken: String
}

struct RefreshedSession: Decodable {
    let accessToken: String
    /// Replaces the stored one. Without it the stored one stays valid.
    let refreshToken: String?
}

/// The answer of `GET /mobile/v1/bootstrap`: who is signed in, and what this version may do.
public struct Account: Sendable, Equatable, Decodable {
    public struct Team: Sendable, Equatable, Identifiable, Decodable {
        public enum Role: String, Sendable {
            case owner = "OWNER"
            case admin = "ADMIN"
            case member = "MEMBER"
        }

        public let id: String
        public let name: String
        public let role: Role

        private enum CodingKeys: String, CodingKey {
            case id, name, role
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            id = try values.decode(String.self, forKey: .id)
            name = try values.decode(String.self, forKey: .name)
            role = (try? values.decode(String.self, forKey: .role)).flatMap(Role.init(rawValue:)) ?? .member
        }
    }

    public let email: String
    /// `nil` when the user has not given a name.
    public let name: String?
    public let teams: [Team]
    /// Names of the feature flags that are on.
    public let features: Set<String>
    /// Oldest supported version of the iOS app.
    let minimumVersion: String?

    private struct User: Decodable {
        let email: String
        let name: Lenient<String>?
    }

    private struct MinimumVersions: Decodable {
        let ios: String?
    }

    private enum CodingKeys: String, CodingKey {
        case user, teams, features, minimumVersions
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let user = try values.decode(User.self, forKey: .user)
        email = user.email
        name = user.name?.value.flatMap { $0.allSatisfy(\.isWhitespace) ? nil : $0 }
        teams = (try? values.decode([Lenient<Team>].self, forKey: .teams))?.compactMap(\.value) ?? []
        let flags = (try? values.decode([String: Lenient<Bool>].self, forKey: .features)) ?? [:]
        features = Set(flags.filter { $0.value.value == true }.keys)
        minimumVersion = (try? values.decode(MinimumVersions.self, forKey: .minimumVersions))?.ios
    }
}

/// Lets one malformed value be skipped instead of failing everything around it.
struct Lenient<Value: Decodable>: Decodable {
    let value: Value?

    init(from decoder: any Decoder) throws {
        value = try? Value(from: decoder)
    }
}
