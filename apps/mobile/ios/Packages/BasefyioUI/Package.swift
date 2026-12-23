// swift-tools-version: 6.1
import PackageDescription

let package = Package(
    name: "BasefyioUI",
    platforms: [.iOS("26.0"), .macOS(.v15)],
    products: [
        .library(name: "BasefyioUI", targets: ["BasefyioUI"]),
    ],
    targets: [
        .target(name: "BasefyioUI"),
    ],
    swiftLanguageModes: [.v6]
)
