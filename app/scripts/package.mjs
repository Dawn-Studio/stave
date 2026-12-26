// Builds and signs dist/Own Flow.app. macOS ties permissions to the signature. Without a certificate that changes
// with every build, so the signature is pinned to the app's identifier and permissions survive updates (idea from
// Robj1925/open-flow, MIT). The price: another app on this Mac could claim the same identifier. Signing with your
// own certificate closes that: set OWN_FLOW_IDENTITY to its SHA-1. Do not use a client's certificate.
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { packager } from "@electron/packager"

const { version } = JSON.parse(readFileSync("package.json", "utf8"))
const electronVersion = JSON.parse(readFileSync("node_modules/electron/package.json", "utf8")).version
const helper = "../helper/.build/release/FlowHelper"
if (!existsSync(helper) || !existsSync("out/main/index.js")) throw new Error("Run `pnpm dist`, which builds everything first")

// "-" signs for this Mac only, with no certificate.
const identity = process.env.OWN_FLOW_IDENTITY ?? "-"
const adHoc = identity === "-"
const bundleId = "local.own-flow"

// Everything is bundled into out/, so the app needs no node_modules.
const stage = mkdtempSync(join(tmpdir(), "own-flow-"))
cpSync("out", join(stage, "out"), { recursive: true })
writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "own-flow", productName: "Own Flow", version, type: "module", main: "out/main/index.js" }))
try {
  const [folder] = await packager({
    dir: stage, name: "Own Flow", platform: "darwin", arch: "arm64", electronVersion, out: "dist", overwrite: true, asar: true, prune: false,
    icon: "build/icon.icns", appBundleId: bundleId, appVersion: version, extraResource: [helper],
    extendInfo: { NSMicrophoneUsageDescription: "Own Flow records your voice while you hold the hotkey and turns it into text on this Mac.", LSMinimumSystemVersion: "15.0",
      NSAudioCaptureUsageDescription: "Own Flow records what others say in a meeting, only while you are recording one.",
      NSAppleEventsUsageDescription: "Own Flow pauses Spotify or Apple Music while you dictate." },
    osxSign: {
      identity,
      identityValidation: !adHoc,
      optionsForFile: () => ({ hardenedRuntime: !adHoc, timestamp: "none", entitlements: ["com.apple.security.cs.allow-jit", "com.apple.security.device.audio-input", "com.apple.security.automation.apple-events"] }),
    },
  })
  if (adHoc) {
    execFileSync("codesign", ["--force", "--sign", "-", "--preserve-metadata=entitlements,flags",
      "--requirements", `=designated => identifier "${bundleId}"`, join(folder, "Own Flow.app")], { stdio: "pipe" })
  }
  execFileSync("codesign", ["--verify", "--deep", "--strict", join(folder, "Own Flow.app")], { stdio: "inherit" })
  console.log(join(folder, "Own Flow.app"))
} finally {
  rmSync(stage, { recursive: true })
}
