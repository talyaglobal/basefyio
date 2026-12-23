// swift-tools-version: 6.1
import PackageDescription

let package = Package(
    name: "BasefyioUI",
    platforms: [.iOS("26.0"), .macOS(.v15)],
    products: [
        .library(name: "BasefyioUI", targets: ["BasefyioUI"]),
    ],
    dependencies: [
        .package(path: "../BasefyioKit"),
    ],
    targets: [
        // The fonts in Resources are the unmodified files of their authors; licences: apps/mobile/licenses.
        .target(name: "BasefyioUI", dependencies: ["BasefyioKit"], resources: [.process("Resources")]),
    ],
    swiftLanguageModes: [.v6]
)
