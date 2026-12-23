import Foundation

/// Reads the fixtures that the iOS and Android tests share. They are outside the package, so they are read from the
/// checkout; that works on macOS and in the simulator, not on a device.
enum Fixture {
    static func data(_ name: String) throws -> Data {
        let mobile = (0..<6).reduce(URL(filePath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        return try Data(contentsOf: mobile.appending(path: "fixtures/\(name).json"))
    }

    static func decode<Value: Decodable>(_ name: String, as type: Value.Type = Value.self) throws -> Value {
        try JSONDecoder().decode(Value.self, from: data(name))
    }
}
