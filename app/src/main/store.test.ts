import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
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

const sql = (text: string) => { const db = new DatabaseSync(join(dir, "flow.db")); db.exec(text); db.close() }
const reopen = (between = () => {}) => { store.close(); between(); store = new Store(dir) }

it("brings a database from the first version up to date and keeps what is in it", () => {
  save("a")
  store.close()
  // As the first version left it.
  sql("ALTER TABLE meetings DROP COLUMN auto_notes; DELETE FROM settings WHERE key = 'indexVersion'; PRAGMA user_version = 1")
  sql(`INSERT INTO meetings VALUES ('M', 'Old call', 1, 60, 'ready', NULL, 'none', NULL, '', '{}')`)
  store = new Store(dir)
  store.rebuildIndex(() => [{ title: "Old call", label: "", text: "budget", kind: "transcript", lines: "1" }] as never)
  expect(store.list("", 5)).toMatchObject([{ id: "a", text: "text a" }])
  expect(store.meetings()).toMatchObject([{ id: "M", autoNotes: true }])
  expect(store.meetings("budget")).toMatchObject([{ id: "M", match: "budget" }])
  expect(store.search({ query: "text", sources: ["dictation"], limit: 5, offset: 0, perMeeting: 3 }).total).toBe(1)
})

it("does not touch a database from a newer version", () => {
  store.close()
  sql("PRAGMA user_version = 99")
  expect(() => new Store(dir)).toThrow("newer version")
  sql("PRAGMA user_version = 2")
  store = new Store(dir)
})

it("puts the copy back when the database is damaged, and keeps the damaged file", () => {
  save("a")
  store.backup()
  reopen(() => writeFileSync(join(dir, "flow.db"), Buffer.alloc(20_000, 7)))
  expect(store.restored).toBe(true)
  expect(store.list("", 5)).toMatchObject([{ id: "a" }])
  expect(readdirSync(dir)).toContain("flow.damaged.db")
  expect(statSync(join(dir, "flow.backup.db")).mode & 0o777).toBe(0o600)
})

it("deleted words are gone from every file", () => {
  save("a", { text: "zebracrossing", raw: "zebracrossing" })
  save("b")
  store.backup()
  const holds = () => readdirSync(dir).filter((name) => statSync(join(dir, name)).isFile() && readFileSync(join(dir, name)).includes("zebracross"))
  expect(holds()).not.toEqual([])
  store.remove("a")
  store.backup()
  expect(holds()).toEqual([])
})

it("a value that makes no sense becomes the default", () => {
  store.updateSettings({ audioDays: 7 })
  reopen(() => sql(`INSERT OR REPLACE INTO settings VALUES ('hotkeys', '[]'), ('theme', '"gone"'), ('liveWords', 'not json')`))
  expect(store.getSettings()).toEqual({ ...DEFAULT_SETTINGS, audioDays: 7 })
})

it("keeps the text when the search index cannot be written", () => {
  vi.spyOn(store as unknown as { indexDictation(): void }, "indexDictation").mockImplementation(() => { throw new Error("broken") })
  save("a")
  expect(store.list("", 5)).toHaveLength(1)
  reopen()
  store.rebuildIndex(() => [])
  expect(store.search({ query: "text", sources: ["dictation"], limit: 5, offset: 0, perMeeting: 3 }).total).toBe(1)
})

it("cancelled dictations go after a day", () => {
  save("old", { outcome: "cancelled", createdAt: Date.now() - 2 * 86_400_000 }); save("new", { outcome: "cancelled" })
  expect(store.expireCancelled()).toBe(1)
  expect(store.list("", 5).map((d) => d.id)).toEqual(["new"])
})

it("finds words in any alphabet, whatever the capitals", () => {
  save("a", { text: "Проверь тесты" })
  expect(store.list("ПРОВЕРЬ", 10)).toHaveLength(1)
  expect(store.list("missing", 10)).toEqual([])
})

it("removes a damaged database after a month", () => {
  const file = join(dir, "flow.damaged.db")
  writeFileSync(file, "x")
  store.expireDamaged()
  expect(existsSync(file)).toBe(true)
  store.expireDamaged(Date.now() + 31 * 86_400_000)
  expect(existsSync(file)).toBe(false)
})
