import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { DEFAULT_SETTINGS } from "@shared/types"
import { Store } from "./store"

let dir: string
let store: Store
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "flow-")); store = new Store(dir) })
afterEach(() => { store.close(); rmSync(dir, { recursive: true }) })

const save = (id: string, extra: object = {}) => store.saveTranscript({ id, outcome: "ok", raw: `raw ${id}`, text: `text ${id}`, seconds: 2, ...extra })

it("keeps settings, ignores unknown keys", () => {
  expect(store.getSettings()).toEqual(DEFAULT_SETTINGS)
  store.updateSettings({ audioDays: 7, nonsense: 1 } as never)
  expect(store.getSettings()).toEqual({ ...DEFAULT_SETTINGS, audioDays: 7 })
})

it("searches literally", () => {
  save("a", { text: "100% done" }); save("b", { text: "100 done" })
  expect(store.list("100%", 10).map((d) => d.id)).toEqual(["a"])
  expect(store.list("", 10)).toHaveLength(2)
})

it("a retry updates text but keeps the date and app", () => {
  save("a", { app: "Slack", createdAt: 5, outcome: "failed", text: "" })
  save("a", { text: "second try" })
  expect(store.list("", 10)).toMatchObject([{ createdAt: 5, app: "Slack", outcome: "ok", text: "second try" }])
})

it("finds recordings without a transcript", () => {
  writeFileSync(store.audioPath("lost"), "x"); writeFileSync(store.audioPath("a"), "x"); save("a")
  expect(store.orphans().map((o) => o.id)).toEqual(["lost"])
})

it("expires audio only when the text is safe", () => {
  for (const id of ["old", "failed", "new"]) writeFileSync(store.audioPath(id), "x")
  save("old", { createdAt: 1 }); save("failed", { createdAt: 1, outcome: "failed", text: "" }); save("new")
  expect(store.expireAudio(0)).toBe(0)
  expect(store.expireAudio(30)).toBe(1)
  expect(["old", "failed", "new"].map((id) => existsSync(store.audioPath(id)))).toEqual([false, true, true])
  expect(store.list("", 10)).toHaveLength(3)
})

it("reports a median of recent dictations", () => {
  for (const [id, ms] of [["a", 100], ["b", 900], ["c", 200]] as const) { save(id); store.markInserted(id, "pasted", ms) }
  expect(store.stats()).toEqual({ count: 3, words: 6, medianMs: 200 })
})

it("is private to this user", () => {
  expect(statSync(join(dir, "flow.db")).mode & 0o777).toBe(0o600)
  expect(statSync(store.recordingsDir).mode & 0o777).toBe(0o700)
})
