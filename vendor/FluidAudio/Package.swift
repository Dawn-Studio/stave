// swift-tools-version: 6.0
// Trimmed from FluidAudio v0.18.8 (Apache-2.0): speech recognition, VAD and diarization only.
// See PATCHES.md for local changes.
import PackageDescription

let package = Package(
    name: "FluidAudio",
    platforms: [.macOS(.v14)],
    products: [.library(name: "FluidAudio", targets: ["FluidAudio"])],
    targets: [
        .target(
            name: "FluidAudio",
            dependencies: ["FastClusterWrapper", "MachTaskSelfWrapper"],
            path: "Sources/FluidAudio",
            exclude: ["ASR/Parakeet/Unified/benchmark.md"],
            swiftSettings: [.define("Diarizer")]
        ),
        .target(name: "FastClusterWrapper", path: "Sources/FastClusterWrapper", publicHeadersPath: "include"),
        .target(name: "MachTaskSelfWrapper", path: "Sources/MachTaskSelfWrapper", publicHeadersPath: "include"),
    ],
    cxxLanguageStandard: .cxx17
)
