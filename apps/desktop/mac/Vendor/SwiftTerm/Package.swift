// swift-tools-version:5.9
// SwiftTerm 1.18.0 (https://github.com/migueldeicaza/SwiftTerm, tag v1.18.0, MIT), its sources as they are but for one line:
// Buffer.swift's debug dump wrote into its author's home folder, here /tmp (the secret scan stops such paths).
// Left out: the iOS views, the docs, the command line tools and tests, and the Metal shader (building it
// needs Xcode's separate Metal toolchain; the Mac view draws with CoreGraphics unless asked otherwise).
import PackageDescription

let package = Package(
    name: "SwiftTerm",
    platforms: [.macOS(.v11)],
    products: [.library(name: "SwiftTerm", targets: ["SwiftTerm"])],
    targets: [.target(name: "SwiftTerm", path: "Sources/SwiftTerm", exclude: ["Mac/README.md"])]
)
