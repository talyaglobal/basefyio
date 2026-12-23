// swift-tools-version: 6.1
import PackageDescription

// macOS is listed so the package builds and tests without Xcode: `swift test`.
let package = Package(
    name: "BasefyioKit",
    platforms: [.iOS("26.0"), .macOS("14.4")],
    products: [
        .library(name: "BasefyioKit", targets: ["BasefyioKit"]),
    ],
    targets: [
        .target(name: "BasefyioKit"),
        // The fixtures are in apps/mobile/fixtures, shared with the Android app; see Fixture.swift.
        .testTarget(name: "BasefyioKitTests", dependencies: ["BasefyioKit"]),
    ],
    swiftLanguageModes: [.v6]
)
