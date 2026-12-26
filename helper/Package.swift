// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "FlowHelper",
    platforms: [.macOS(.v15)],
    dependencies: [.package(path: "../vendor/FluidAudio")],
    targets: [
        // Pure logic, no macOS permissions needed, unit tested.
        .target(name: "FlowCore", swiftSettings: [.swiftLanguageMode(.v5)]),
        .executableTarget(
            name: "FlowHelper",
            dependencies: ["FlowCore", .product(name: "FluidAudio", package: "FluidAudio")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(name: "FlowCoreTests", dependencies: ["FlowCore"], swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
