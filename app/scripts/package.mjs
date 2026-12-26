// Builds and signs dist/Stave.app. macOS ties permissions to the signature. Without a certificate that changes
// with every build, so the signature is pinned to the app's identifier and permissions survive updates (idea from
// Robj1925/open-flow, MIT). The price: another app on this Mac could claim the same identifier. Signing with your
// own certificate closes that, see the README. Do not use a client's certificate.
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses"
import { sign } from "@electron/osx-sign"
import { packager } from "@electron/packager"

const { version } = JSON.parse(readFileSync("package.json", "utf8"))
const electronVersion = JSON.parse(readFileSync("node_modules/electron/package.json", "utf8")).version
const helper = "../helper/.build/release/FlowHelper"
if (![helper, "out/main/index.js", "out/mcp/mcp.mjs"].every(existsSync)) throw new Error("Run `pnpm dist`, which builds everything first")

// "-" signs for this Mac only, with no certificate.
const identity = process.env.STAVE_IDENTITY ?? "-"
const adHoc = identity === "-"
// The app's first name. Changing it would make macOS ask for every permission again.
const bundleId = "local.own-flow"
// A build for automatic tests: it may be opened with a debugging port, which the normal one refuses.
const testable = process.env.STAVE_TEST_BUILD === "1"

// Everything is bundled into out/, so the app needs no node_modules.
const stage = mkdtempSync(join(tmpdir(), "stave-"))
for (const part of ["main", "preload", "renderer"]) cpSync(join("out", part), join(stage, "out", part), { recursive: true })
writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "stave", productName: "Stave", version, type: "module", main: "out/main/index.js", ...(testable ? { testable } : {}) }))
try {
  const [folder] = await packager({
    dir: stage, name: "Stave", platform: "darwin", arch: "arm64", electronVersion, out: testable ? "dist/test" : "dist", overwrite: true, asar: true, prune: false,
    icon: "build/icon.icns", appBundleId: bundleId, appVersion: version, extraResource: [helper, "out/mcp/mcp.mjs", "scripts/mcp"],
    extendInfo: {
      LSMinimumSystemVersion: "15.0",
      NSMicrophoneUsageDescription: "Stave records your voice from when you press the hotkey until you finish, and during meetings you record. It becomes text on this Mac.",
      NSAudioCaptureUsageDescription: "Stave records what others say in a meeting, only while you are recording one.",
      NSAppleEventsUsageDescription: "Stave pauses Spotify or Apple Music while you dictate.",
    },
  })
  const app = join(folder, "Stave.app")

  // Without these, another program could start this app with its own code and use the microphone in its name.
  await flipFuses(app, {
    version: FuseVersion.V1,
    strictlyRequireAllFuses: true,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: false, // There are no cookies, and it asks for the keychain.
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    [FuseV1Options.WasmTrapHandlers]: true,
  })

  const entitlements = [
    "com.apple.security.cs.allow-jit", "com.apple.security.device.audio-input", "com.apple.security.automation.apple-events",
    // Only code from one team may load together, and there is no team without a certificate from Apple.
    "com.apple.security.cs.disable-library-validation",
  ]
  await sign({ app, platform: "darwin", version: electronVersion, identity, identityValidation: !adHoc, optionsForFile: () => ({ hardenedRuntime: true, timestamp: "none", entitlements }) })
  if (adHoc) {
    execFileSync("codesign", ["--force", "--sign", "-", "--preserve-metadata=entitlements,flags",
      "--requirements", `=designated => identifier "${bundleId}"`, app], { stdio: "pipe" })
  }
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" })
  console.log(app)
} finally {
  rmSync(stage, { recursive: true })
}
