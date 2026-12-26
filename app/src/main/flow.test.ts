import { EventEmitter } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { PillState } from "@shared/types"
import { Flow } from "./flow"
import type { Helper } from "./helper"
import type { HelperEvent } from "./protocol"
import { Store } from "./store"

let dir: string
let store: Store
let send: ReturnType<typeof vi.fn>
let restart: ReturnType<typeof vi.fn>
let bus: EventEmitter
let pills: PillState[]
let flow: Flow
let music: { pause: ReturnType<typeof vi.fn<() => void>>; resume: ReturnType<typeof vi.fn<() => void>> }
const event = (value: HelperEvent) => bus.emit("event", value)
const sent = (cmd: string) => send.mock.calls.map(([command]) => command).filter((command) => command.cmd === cmd)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flow-"))
  mkdirSync(join(dir, "models/ribbon-1"), { recursive: true })
  store = new Store(dir)
  send = vi.fn(() => true)
  restart = vi.fn()
  bus = Object.assign(new EventEmitter(), { send, restart })
  music = { pause: vi.fn(), resume: vi.fn() }
  flow = new Flow(store, bus as unknown as Helper, join(dir, "models"), music)
  pills = []
  flow.on("pill", (state) => pills.push(state))
  event({ event: "started" })
})
afterEach(() => { store.close(); rmSync(dir, { recursive: true }) })

it("saves the text before inserting it, with raw kept", () => {
  store.addDictionary("useAuth", "use auth")
  send.mockImplementation((command) => { if (command.cmd === "insert") expect(store.has("a")).toBe(true); return true })
  event({ event: "state", state: "recording", id: "a" })
  event({ event: "state", state: "transcribing", id: "a" })
  event({ event: "transcript", id: "a", outcome: "ok", text: "Um, fix use auth.", pid: 7, seconds: 2, releasedAt: 1 })
  expect(sent("insert")).toEqual([{ cmd: "insert", id: "a", text: "Fix useAuth. ", pid: 7, releasedAt: 1 }])
  expect(store.list("", 1)[0]).toMatchObject({ raw: "Um, fix use auth.", text: "Fix useAuth." })
  event({ event: "inserted", id: "a", result: "pasted", totalMs: 210 })
  expect(pills.at(-1)).toEqual({ kind: "hidden" })
  expect(store.list("", 1)[0]).toMatchObject({ result: "pasted", totalMs: 210 })
})

it("keeps the words and says so when the app changed", () => {
  event({ event: "transcript", id: "a", outcome: "ok", text: "Hello.", seconds: 1 })
  event({ event: "inserted", id: "a", result: "targetChanged" })
  expect(pills.at(-1)).toMatchObject({ kind: "message" })
  expect(store.lastText()).toBe("Hello.")
})

it("finishing one dictation does not hide the pill of the next", () => {
  event({ event: "state", state: "recording", id: "b" })
  event({ event: "inserted", id: "a", result: "pasted" })
  expect(pills.at(-1)).toMatchObject({ kind: "recording" })
})

it("recovers lost recordings, but not the one in progress, and never inserts them", () => {
  for (const id of ["lost", "now"]) writeFileSync(store.audioPath(id), "x")
  event({ event: "state", state: "recording", id: "now" })
  event({ event: "model", state: "ready" })
  expect(sent("retry").map((command) => command.id)).toEqual(["lost"])
  event({ event: "transcript", id: "lost", outcome: "ok", text: "Found.", retry: true, seconds: 2 })
  expect(sent("insert")).toEqual([])
  expect(store.list("", 5).map((d) => d.text)).toEqual(["Found."])
})

it("restarts the helper once when permission arrives", () => {
  const status = { event: "status" as const, microphone: "granted" as const, systemAudio: "unknown" as const, devices: [], activeDevice: "", globeKeyBusy: false }
  event({ ...status, insertion: "granted" })
  expect(restart).not.toHaveBeenCalled()
  event({ ...status, insertion: "denied" })
  event({ ...status, insertion: "granted" })
  event({ ...status, insertion: "granted" })
  expect(restart).toHaveBeenCalledTimes(1)
})

it("live words look like the inserted text and never show after release", () => {
  const live: unknown[] = []
  flow.on("live", (words) => live.push(words))
  store.addDictionary("useAuth", "use auth")
  event({ event: "state", state: "recording", id: "a" })
  event({ event: "live", text: "Um, fix use auth", tentative: 1 })
  event({ event: "state", state: "transcribing", id: "a" })
  event({ event: "live", text: "Late", tentative: 1 })
  expect(live).toEqual([{ text: "Fix useAuth", tentative: 1 }])
})

it("pauses music only while recording, and only when wanted", () => {
  event({ event: "state", state: "recording", id: "a" })
  event({ event: "state", state: "handsFree" })
  event({ event: "state", state: "transcribing", id: "a" })
  expect(music.pause).toHaveBeenCalledTimes(1)
  expect(music.resume).toHaveBeenCalledTimes(1)
  store.updateSettings({ pauseMusic: false })
  event({ event: "state", state: "recording", id: "b" })
  expect(music.pause).toHaveBeenCalledTimes(1)
  bus.emit("exit")
  expect(music.resume).toHaveBeenCalledTimes(2)
})

it("a failed transcription stays in history", () => {
  event({ event: "transcript", id: "a", outcome: "failed", message: "The speech model is not loaded", seconds: 3 })
  expect(store.list("", 1)[0]).toMatchObject({ outcome: "failed", message: "The speech model is not loaded" })
  expect(sent("insert")).toEqual([])
})

it("shows live words only once there are some", () => {
  const live: string[] = []
  flow.on("live", ({ text }) => live.push(text))
  event({ event: "state", state: "recording", id: "a" })
  event({ event: "live", text: "", tentative: 0 })
  event({ event: "live", text: "Um", tentative: 1 })
  event({ event: "live", text: "Um, hello", tentative: 1 })
  expect(live).toEqual(["Hello"])
})

it("a single press starts a dictation unless the setting says hold", () => {
  expect(sent("configure").at(-1)).toMatchObject({ tapStarts: true })
  flow.updateSettings({ activation: "hold" })
  expect(sent("configure").at(-1)).toMatchObject({ tapStarts: false })
})

it("an accidental press disappears without a trace, and leaves the next recording alone", () => {
  event({ event: "state", state: "recording", id: "a" })
  event({ event: "state", state: "idle", id: "a" })
  expect(pills.at(-1)).toEqual({ kind: "hidden" })
  expect(store.list("", 5)).toEqual([])
  event({ event: "state", state: "recording", id: "b" })
  event({ event: "state", state: "transcribing", id: "b" })
  event({ event: "state", state: "recording", id: "c" })
  event({ event: "state", state: "idle", id: "b" })
  expect(pills.at(-1)).toMatchObject({ kind: "recording" })
  expect(music.resume).toHaveBeenCalledTimes(2)
})

it("pastes the last dictation with the chosen shortcut", () => {
  const pasteHotkey = { modifiers: ["fn"], key: 9, label: "Fn V" }
  flow.updateSettings({ pasteHotkey })
  expect(sent("configure").at(-1)).toMatchObject({ pasteHotkey })
  event({ event: "transcript", id: "a", outcome: "ok", text: "Hello.", seconds: 1 })
  event({ event: "inserted", id: "a", result: "targetChanged" })
  expect(pills.at(-1)).toMatchObject({ text: "You switched apps. Fn V pastes it here" })
  event({ event: "pasteLast" })
  expect(sent("insert").at(-1)).toEqual({ cmd: "insert", id: "", text: "Hello. " })
})

it("a retry that fails, or finds nothing, keeps the text there was", () => {
  event({ event: "transcript", id: "a", outcome: "ok", text: "Hello.", seconds: 1 })
  for (const outcome of ["failed", "noSpeech"] as const) event({ event: "transcript", id: "a", outcome, retry: true, seconds: 1 })
  expect(store.list("", 5)).toMatchObject([{ outcome: "ok", text: "Hello." }])
  expect(pills.at(-1)).toMatchObject({ kind: "message", tone: "error" })
})

it("a dictation deleted during a retry stays deleted", () => {
  event({ event: "transcript", id: "a", outcome: "failed", seconds: 1 })
  flow.retry("a")
  store.remove("a")
  event({ event: "transcript", id: "a", outcome: "ok", text: "Back again.", retry: true, seconds: 1 })
  expect(store.list("", 5)).toEqual([])
})

it("still inserts the words when they cannot be saved, and says so", () => {
  vi.spyOn(store, "saveTranscript").mockImplementation(() => { throw new Error("database or disk is full") })
  event({ event: "transcript", id: "a", outcome: "ok", text: "Hello.", seconds: 1 })
  expect(sent("insert")).toHaveLength(1)
  event({ event: "inserted", id: "a", result: "typed" })
  expect(pills.at(-1)).toMatchObject({ kind: "message", text: expect.stringContaining("Not saved") })
})

it("a message during a recording does not hide that it records", () => {
  event({ event: "state", state: "recording", id: "a" })
  event({ event: "notice", message: "The microphone changed" })
  expect(pills.at(-1)).toEqual({ kind: "recording", handsFree: false, note: "The microphone changed" })
})

it("keeps what was cancelled, but does not insert it", () => {
  event({ event: "transcript", id: "a", outcome: "cancelled", seconds: 9 })
  expect(store.list("", 1)[0]).toMatchObject({ outcome: "cancelled" })
  expect(sent("insert")).toEqual([])
})

it("pastes the newest words again even when they could not be saved", () => {
  event({ event: "transcript", id: "a", outcome: "ok", text: "Old.", seconds: 1 })
  const full = vi.spyOn(store, "saveTranscript").mockImplementation(() => { throw new Error("disk full") })
  event({ event: "transcript", id: "b", outcome: "ok", text: "New.", seconds: 1 })
  flow.pasteLast()
  expect(sent("insert").at(-1).text).toBe("New. ")
  full.mockRestore()
  event({ event: "transcript", id: "c", outcome: "ok", text: "Newest.", seconds: 1 })
  flow.pasteLast()
  expect(sent("insert").at(-1).text).toBe("Newest. ")
})

it("gives up on a recording that stops the helper again and again", () => {
  writeFileSync(store.audioPath("bad"), Buffer.alloc(64_000))
  for (let attempt = 0; attempt < 5; attempt++) {
    event({ event: "model", state: "ready" })
    bus.emit("exit")
    event({ event: "started" })
  }
  expect(sent("retry")).toHaveLength(3)
  expect(store.list("", 1)[0]).toMatchObject({ id: "bad", outcome: "failed", seconds: 2, hasAudio: true })
})

it("says so when the recorder does not come back", () => {
  vi.useFakeTimers()
  bus.emit("exit")
  event({ event: "started" })
  vi.advanceTimersByTime(6000)
  expect(pills.at(-1)).toEqual({ kind: "hidden" })
  bus.emit("exit")
  vi.advanceTimersByTime(6000)
  expect(pills.at(-1)).toMatchObject({ tone: "error", text: expect.stringContaining("not running") })
  vi.useRealTimers()
})

it("says that the words are back when the helper stopped before they were inserted", () => {
  event({ event: "state", state: "recording", id: "a" })
  event({ event: "state", state: "transcribing", id: "a" })
  writeFileSync(store.audioPath("a"), "x")
  bus.emit("exit")
  event({ event: "started" })
  event({ event: "model", state: "ready" })
  event({ event: "transcript", id: "a", outcome: "ok", text: "Hello.", seconds: 1, retry: true })
  expect(pills.at(-1)).toMatchObject({ text: expect.stringContaining("Your words are back") })
  flow.pasteLast()
  expect(sent("insert").at(-1).text).toBe("Hello. ")
})
