// swift-tools-version: 6.1
import PackageDescription

// macOS is listed so the package builds and tests without Xcode: `swift test`.
let package = Package(
    name: "BasefyioKit",
    platforms: [.iOS("26.0"), .macOS(.v14)],
    products: [
        .library(name: "BasefyioKit", targets: ["BasefyioKit"]),
    ],
    targets: [
        .target(name: "BasefyioKit"),
        .testTarget(
            name: "BasefyioKitTests",
            dependencies: ["BasefyioKit"],
            resources: [.copy("Fixtures")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
