import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { log, reason } from "./log"
import { settingsSchema } from "./schemas"
import { createIndex, findInMeetings, INDEX_VERSION, removePassages, savePassages, searchPassages, type Passage, type SearchOptions } from "./search"
import { DEFAULT_SETTINGS, type Dictation, type DictionaryEntry, type FoundMeeting, type InsertResult, type Meeting, type MeetingState, type Outcome, type Settings, type Stats } from "@shared/types"

interface Row {
  id: string; created_at: number; outcome: string; raw: string; text: string; message: string | null
  app: string | null; seconds: number; device: string | null
  transcribe_ms: number | null; total_ms: number | null; result: string | null
}

export interface TranscriptRecord {
  id: string; outcome: Outcome; raw: string; text: string; message?: string | null
  app?: string | null; seconds: number; device?: string | null; transcribeMs?: number | null; createdAt?: number
}

const DAY = 86_400_000

/** Each step runs once, in order. Never change one that has been released; add the next. */
const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS dictations (
     id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, outcome TEXT NOT NULL, raw TEXT NOT NULL, text TEXT NOT NULL,
     message TEXT, app TEXT, seconds REAL NOT NULL, device TEXT, transcribe_ms REAL, total_ms REAL, result TEXT);
   CREATE INDEX IF NOT EXISTS dictations_created ON dictations (created_at DESC);
   CREATE TABLE IF NOT EXISTS dictionary (id INTEGER PRIMARY KEY, write TEXT NOT NULL, heard TEXT);
   CREATE TABLE IF NOT EXISTS meetings (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, started_at INTEGER NOT NULL, seconds REAL NOT NULL, state TEXT NOT NULL, message TEXT,
     notes_state TEXT NOT NULL, notes_message TEXT, my_notes TEXT NOT NULL, speakers TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  "ALTER TABLE meetings ADD COLUMN auto_notes INTEGER NOT NULL DEFAULT 1",
]

/** Opens the database and brings its tables up to date. */
function open(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  try {
    chmodSync(file, 0o600)
    db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON")
    const { quick_check: health } = db.prepare("PRAGMA quick_check(1)").get() as { quick_check: string }
    if (health !== "ok") throw Object.assign(new Error("the database is damaged"), { errcode: 11 })
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number }
    if (version > MIGRATIONS.length) throw new Error("The database was made by a newer version of Stave")
    MIGRATIONS.slice(version).forEach((sql, index) => db.exec(`BEGIN; ${sql}; PRAGMA user_version = ${version + index + 1}; COMMIT`))
    // Before the second step deleted text was only marked as free. Writing the file anew removes it.
    if (version === 1) db.exec("VACUUM")
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** SQLite's own LIKE ignores capitals only in English. */
const addContains = (db: DatabaseSync) => db.function("contains", { deterministic: true }, (text, lowerCase) => Number(String(text ?? "").toLowerCase().includes(String(lowerCase))))

/** SQLite's codes for a damaged file and for something that is no database. */
/** Choices about what Claude may see. When one cannot be read, the answer is no. */
const CONSENT = new Set(["autoNotes", "claudeMeetings", "claudeDictations"])

const isDamaged = (error: unknown) => [11, 26].includes((error as { errcode?: number }).errcode ?? 0)

export class Store {
  readonly recordingsDir: string
  /** The database was damaged, and the copy took its place. */
  readonly restored: boolean = false
  private readonly db: DatabaseSync
  private readonly backupFile: string | null = null

  /** readOnly is for the MCP server: it can never change or create anything. */
  constructor(dir: string, { readOnly = false } = {}) {
    this.recordingsDir = join(dir, "recordings")
    if (readOnly) {
      this.db = new DatabaseSync(join(dir, "flow.db"), { readOnly: true, timeout: 2000 })
      addContains(this.db)
      return
    }
    mkdirSync(this.recordingsDir, { recursive: true, mode: 0o700 })
    chmodSync(this.recordingsDir, 0o700)
    const file = join(dir, "flow.db")
    this.backupFile = join(dir, "flow.backup.db")
    try { this.db = open(file) } catch (error) {
      if (!isDamaged(error) || !existsSync(this.backupFile)) throw error
      log(`${reason(error)}. Using the copy from ${statSync(this.backupFile).mtime.toISOString()}; the damaged file is kept as flow.damaged.db`)
      for (const end of ["", "-wal", "-shm"]) if (existsSync(file + end)) renameSync(file + end, join(dir, `flow.damaged.db${end}`))
      copyFileSync(this.backupFile, file)
      this.db = open(file)
      this.restored = true
    }
    addContains(this.db)
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'passages'").get()) {
      createIndex(this.db)
      this.setIndexVersion(0)
    }
  }

  /**
   * One copy next to the database, made again after something is deleted so that it does not outlive the original.
   * False when deleted words may still wait in the write-ahead log, because a search by Claude held it at that moment.
   */
  backup(): boolean {
    if (!this.backupFile) return true
    const clean = this.forget()
    const next = `${this.backupFile}.new`
    try {
      rmSync(next, { force: true })
      this.db.prepare("VACUUM INTO ?").run(next)
      chmodSync(next, 0o600)
      renameSync(next, this.backupFile)
    } catch (error) { log(`the copy of the database was not made: ${reason(error)}`) }
    return clean
  }

  /** Deleted words must not wait in the write-ahead log. */
  private forget(): boolean { return this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy === 0 }

  private setIndexVersion(version: number) {
    this.db.prepare("INSERT INTO settings VALUES ('indexVersion', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(version))
  }

  close() { this.db.close() }

  audioPath(id: string) { return join(this.recordingsDir, `${id}.wav`) }

  // Settings

  getSettings(): Settings {
    const saved = Object.fromEntries((this.db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[]).map((row) => [row.key, row.value]))
    // A value that is missing or makes no sense becomes the default, except consent.
    const settings = Object.entries(settingsSchema.shape).map(([key, schema]) => {
      try { return [key, schema.parse(JSON.parse(saved[key]!))] } catch { return [key, CONSENT.has(key) && key in saved ? false : DEFAULT_SETTINGS[key as keyof Settings]] }
    })
    return Object.fromEntries(settings) as Settings
  }

  updateSettings(change: Partial<Settings>): Settings {
    const save = this.db.prepare("INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    for (const [key, value] of Object.entries(change)) {
      if (key in DEFAULT_SETTINGS && value !== undefined) save.run(key, JSON.stringify(value))
    }
    return this.getSettings()
  }

  // Dictations

  /** Inserts a dictation, or updates the text of one being transcribed again. */
  saveTranscript(record: TranscriptRecord) {
    this.db.prepare(`
      INSERT INTO dictations (id, created_at, outcome, raw, text, message, app, seconds, device, transcribe_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET outcome = excluded.outcome, raw = excluded.raw, text = excluded.text,
        message = excluded.message, transcribe_ms = excluded.transcribe_ms
    `).run(record.id, record.createdAt ?? Date.now(), record.outcome, record.raw, record.text, record.message ?? null,
      record.app ?? null, record.seconds, record.device ?? null, record.transcribeMs ?? null)
    // The text is safe by now. An index that could not be written is built again at the next start.
    try { this.indexDictation(record.id) } catch (error) {
      log(`the search index was not updated: ${reason(error)}`)
      this.setIndexVersion(0)
    }
  }

  private indexDictation(id: string) {
    const row = this.db.prepare("SELECT created_at, app, text FROM dictations WHERE id = ?").get(id) as Pick<Row, "created_at" | "app" | "text">
    savePassages(this.db, "dictation", id, row.created_at, row.text ? [{ kind: "dictation", title: "", label: row.app ?? "", text: row.text, lines: "" }] : [])
  }

  markInserted(id: string, result: InsertResult, totalMs: number | null) {
    this.db.prepare("UPDATE dictations SET result = ?, total_ms = ? WHERE id = ?").run(result, totalMs, id)
  }

  has(id: string) { return this.db.prepare("SELECT 1 FROM dictations WHERE id = ?").get(id) !== undefined }

  list(query: string, limit: number): Dictation[] {
    const wanted = query.trim().toLowerCase()
    const audio = new Set(readdirSync(this.recordingsDir))
    const rows = this.db.prepare(`
      SELECT * FROM dictations WHERE ? = '' OR contains(text, ?) OR contains(raw, ?) OR contains(app, ?)
      ORDER BY created_at DESC LIMIT ?`).all(wanted, wanted, wanted, wanted, limit) as unknown as Row[]
    return rows.map((row) => ({
      id: row.id, createdAt: row.created_at, outcome: row.outcome as Outcome, raw: row.raw, text: row.text,
      message: row.message, app: row.app, seconds: row.seconds, device: row.device, hasAudio: audio.has(`${row.id}.wav`),
      transcribeMs: row.transcribe_ms, totalMs: row.total_ms, result: row.result as InsertResult | null,
    }))
  }

  lastText(): string | null {
    const row = this.db.prepare("SELECT text FROM dictations WHERE outcome = 'ok' AND text <> '' ORDER BY created_at DESC LIMIT 1").get()
    return (row as { text: string } | undefined)?.text ?? null
  }

  remove(id: string) {
    this.db.prepare("DELETE FROM dictations WHERE id = ?").run(id)
    removePassages(this.db, id)
    rmSync(this.audioPath(id), { force: true })
    this.forget()
  }

  stats(now = Date.now()): Stats {
    const rows = this.db.prepare("SELECT text, total_ms FROM dictations WHERE outcome = 'ok' AND created_at > ?")
      .all(now - 7 * DAY) as { text: string; total_ms: number | null }[]
    const times = rows.flatMap((row) => (row.total_ms === null ? [] : [row.total_ms])).sort((a, b) => a - b)
    return {
      count: rows.length,
      words: rows.reduce((sum, row) => sum + (row.text.match(/\S+/g)?.length ?? 0), 0),
      medianMs: times[Math.floor((times.length - 1) / 2)] ?? null,
    }
  }

  /** Recordings that never got a transcript, for example because the app was killed. */
  orphans(): { id: string; path: string; createdAt: number; seconds: number }[] {
    return readdirSync(this.recordingsDir)
      .filter((file) => file.endsWith(".wav") && !this.has(file.slice(0, -4)))
      .map((file) => {
        const path = join(this.recordingsDir, file)
        const { birthtimeMs, size } = statSync(path)
        // 16,000 samples of two bytes a second.
        return { id: file.slice(0, -4), path, createdAt: Math.round(birthtimeMs), seconds: size / 32_000 }
      })
  }

  /** A damaged database still holds words you delete later, so it goes after a month. */
  expireDamaged(now = Date.now()) {
    for (const end of ["", "-wal", "-shm"]) {
      const file = join(this.recordingsDir, `../flow.damaged.db${end}`)
      const { ctimeMs = now } = statSync(file, { throwIfNoEntry: false }) ?? {}
      if (ctimeMs < now - 30 * DAY) rmSync(file)
    }
  }

  /** Cancelled recordings go after a day. */
  expireCancelled(now = Date.now()): number {
    const rows = this.db.prepare("SELECT id FROM dictations WHERE outcome = 'cancelled' AND created_at < ?").all(now - DAY) as { id: string }[]
    for (const { id } of rows) this.remove(id)
    return rows.length
  }

  /** Deletes audio older than `days`, except recordings that still need a transcript. */
  expireAudio(days: number, now = Date.now()): number {
    if (days <= 0) return 0
    const rows = this.db.prepare("SELECT id FROM dictations WHERE outcome <> 'failed' AND created_at < ?").all(now - days * DAY) as { id: string }[]
    let removed = 0
    for (const { id } of rows) {
      if (!existsSync(this.audioPath(id))) continue
      rmSync(this.audioPath(id))
      removed += 1
    }
    return removed
  }

  // Dictionary

  dictionary(): DictionaryEntry[] {
    return this.db.prepare("SELECT id, write, heard FROM dictionary ORDER BY write COLLATE NOCASE").all() as unknown as DictionaryEntry[]
  }

  addDictionary(write: string, heard: string | null) {
    const cleanWrite = write.trim()
    if (cleanWrite) this.db.prepare("INSERT INTO dictionary (write, heard) VALUES (?, ?)").run(cleanWrite, heard?.trim() || null)
  }

  removeDictionary(id: number) { this.db.prepare("DELETE FROM dictionary WHERE id = ?").run(id) }

  // Meetings

  saveMeeting(meeting: Meeting) {
    this.db.prepare(`
      INSERT INTO meetings (id, title, started_at, seconds, state, message, notes_state, notes_message, my_notes, speakers, auto_notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET title = excluded.title, seconds = excluded.seconds, state = excluded.state, message = excluded.message,
        notes_state = excluded.notes_state, notes_message = excluded.notes_message, my_notes = excluded.my_notes, speakers = excluded.speakers, auto_notes = excluded.auto_notes
    `).run(meeting.id, meeting.title, meeting.startedAt, meeting.seconds, meeting.state, meeting.message,
      meeting.notesState, meeting.notesMessage, meeting.myNotes, JSON.stringify(meeting.speakers), Number(meeting.autoNotes))
  }

  meeting(id: string): Meeting | null {
    const row = this.db.prepare("SELECT * FROM meetings WHERE id = ?").get(id) as MeetingRow | undefined
    return row ? toMeeting(row) : null
  }

  /** Newest first. A search looks at titles, notes and transcripts, and always leaves the meeting being recorded in the list. */
  meetings(query = ""): FoundMeeting[] {
    const all = (this.db.prepare("SELECT * FROM meetings ORDER BY started_at DESC").all() as unknown as MeetingRow[]).map(toMeeting)
    const wanted = query.trim()
    if (!wanted) return all.map((meeting) => ({ ...meeting, match: null, line: null }))
    const found = findInMeetings(this.db, wanted)
    return all.map((meeting) => ({ ...meeting, match: null, line: null, ...found.get(meeting.id) }))
      .filter((meeting) => meeting.match || meeting.state === "recording" || meeting.title.toLowerCase().includes(wanted.toLowerCase()))
  }

  removeMeeting(id: string) {
    this.db.prepare("DELETE FROM meetings WHERE id = ?").run(id)
    removePassages(this.db, id)
    this.forget()
  }

  // Search, for Claude

  indexMeeting(meeting: Meeting, passages: Passage[]) { savePassages(this.db, "meeting", meeting.id, meeting.startedAt, passages) }

  /** Builds the index from scratch when it is missing or was made by an older version. */
  rebuildIndex(passagesOf: (id: string) => Passage[]) {
    const saved = this.db.prepare("SELECT value FROM settings WHERE key = 'indexVersion'").get() as { value: string } | undefined
    if (Number(saved?.value) === INDEX_VERSION) return
    this.db.exec("BEGIN; DROP TABLE passages")
    createIndex(this.db)
    for (const { id } of this.db.prepare("SELECT id FROM dictations").all() as { id: string }[]) this.indexDictation(id)
    for (const meeting of this.meetings()) this.indexMeeting(meeting, passagesOf(meeting.id))
    this.setIndexVersion(INDEX_VERSION)
    this.db.exec("COMMIT")
  }

  search(options: SearchOptions) {
    // One moment in time, even when the app changes something between the questions.
    this.db.exec("BEGIN")
    try { return searchPassages(this.db, options) } finally { this.db.exec("COMMIT") }
  }

  dictation(id: string): Pick<Dictation, "id" | "createdAt" | "app" | "text"> | null {
    const row = this.db.prepare("SELECT id, created_at, app, text FROM dictations WHERE id = ?").get(id) as Row | undefined
    return row ? { id: row.id, createdAt: row.created_at, app: row.app, text: row.text } : null
  }

  /** Ids that start with these characters. */
  idsLike(source: "meeting" | "dictation", start: string): string[] {
    return (this.db.prepare(`SELECT id FROM ${source === "meeting" ? "meetings" : "dictations"} WHERE substr(id, 1, ?) = ? COLLATE NOCASE LIMIT 3`).all(start.length, start) as { id: string }[]).map((row) => row.id)
  }
}

interface MeetingRow {
  id: string; title: string; started_at: number; seconds: number; state: string; message: string | null
  notes_state: string; notes_message: string | null; my_notes: string; speakers: string; auto_notes: number
}

const toMeeting = (row: MeetingRow): Meeting => ({
  id: row.id, title: row.title, startedAt: row.started_at, seconds: row.seconds, state: row.state as MeetingState, message: row.message,
  notesState: row.notes_state as Meeting["notesState"], notesMessage: row.notes_message, myNotes: row.my_notes, speakers: JSON.parse(row.speakers) as Record<string, string>,
  autoNotes: row.auto_notes !== 0,
})
