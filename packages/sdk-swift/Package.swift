// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "Basefyio",
    platforms: [.iOS(.v15), .macOS(.v12), .tvOS(.v15), .watchOS(.v8)],
    products: [.library(name: "Basefyio", targets: ["Basefyio"])],
    targets: [
        .target(name: "Basefyio"),
        .testTarget(name: "BasefyioTests", dependencies: ["Basefyio"]),
    ]
)
