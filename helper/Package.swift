// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "FlowHelper",
    platforms: [.macOS(.v15)],
    dependencies: [.package(path: "../vendor/FluidAudio")],
    targets: [
        // Pure logic, no macOS permissions needed, unit tested.
        .target(name: "FlowCore"),
        .executableTarget(
            name: "FlowHelper",
            dependencies: ["FlowCore", .product(name: "FluidAudio", package: "FluidAudio")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(name: "FlowCoreTests", dependencies: ["FlowCore"], exclude: ["messages.json"], swiftSettings: [.swiftLanguageMode(.v5)]),
        // Files, the clipboard and the program itself. No microphone, no speech model, no key presses.
        .testTarget(name: "FlowHelperTests", dependencies: ["FlowHelper"], swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
