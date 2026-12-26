import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Helper } from "./helper"
import { helperEvent, type HelperCommand, type HelperEvent } from "./protocol"

// The Swift side is tested against the same file.
const messages = JSON.parse(readFileSync(join(import.meta.dirname, "../../../helper/Tests/FlowCoreTests/messages.json"), "utf8")) as { commands: unknown[]; events: unknown[] }

it("understands every event the helper can send", () => {
  for (const event of messages.events) expect(helperEvent.parse(event)).toEqual(event)
})

it("sends every command the way the helper reads it", () => {
  const right = { modifiers: ["rightOption"], key: null, label: "Right Option ⌥" }
  const commands: HelperCommand[] = [
    { cmd: "configure", recordingsDir: "/r", hotkeys: [right], pasteHotkey: { modifiers: ["control", "option"], key: 9, label: "⌃⌥ V" }, tapStarts: true, microphone: null, liveWords: true, sounds: false, vocabulary: ["Next.js"], model: "/m" },
    { cmd: "insert", id: "a", text: "Hello. ", pid: 7, releasedAt: 1.5 },
    { cmd: "retry", id: "a", path: "/r/a.wav" },
    { cmd: "chooseHotkey", use: "paste" },
    { cmd: "requestPermission", name: "systemAudio" },
    { cmd: "meetingStart", id: "m", folder: "/f", elapsed: 12.5 },
    { cmd: "meetingProcess", id: "m", folder: "/f", speakerModel: "/s" },
    { cmd: "meetingStop" },
    { cmd: "stopChoosingHotkey" },
    { cmd: "status" },
  ]
  expect(commands).toEqual(messages.commands)
})

let dir: string
let helper: Helper | null = null
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "flow-")); vi.spyOn(console, "error").mockImplementation(() => {}) })
afterEach(() => { helper?.stop(); rmSync(dir, { recursive: true }); vi.restoreAllMocks() })

function run(script: string) {
  const path = join(dir, "helper")
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o700)
  const started = helper = new Helper(path)
  const events: HelperEvent[] = []
  started.on("event", (event) => events.push(event))
  started.start()
  return events
}

it("skips a message it does not understand and never logs what was in it", async () => {
  const events = run(`echo '{"event":"live","text":"secret"}'; echo 'secret {'; echo '{"event":"started"}'; cat`)
  await vi.waitFor(() => expect(events).toEqual([{ event: "started" }]), 5000)
  expect(vi.mocked(console.error).mock.calls.flat().join()).not.toContain("secret")
})

it("starts the helper again when it stops, and an error in a listener does not end the app", async () => {
  const events = run(`echo '{"event":"started"}'; exit 3`)
  helper!.on("event", () => { throw new Error("listener") })
  await vi.waitFor(() => expect(events.length).toBeGreaterThan(1), 5000)
  expect(vi.mocked(console.error).mock.calls.flat()).toContain("helper stopped (3)")
})
