import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createIndex, INDEX_VERSION, removePassages, savePassages, searchPassages, type Passage, type SearchOptions } from "./search"
import { DEFAULT_SETTINGS, type Dictation, type DictionaryEntry, type InsertResult, type Meeting, type MeetingState, type Outcome, type Settings, type Stats } from "@shared/types"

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

export class Store {
  readonly recordingsDir: string
  private readonly db: DatabaseSync

  /** readOnly is for the MCP server: it can never change or create anything. */
  constructor(dir: string, { readOnly = false } = {}) {
    this.recordingsDir = join(dir, "recordings")
    if (readOnly) {
      this.db = new DatabaseSync(join(dir, "flow.db"), { readOnly: true, timeout: 2000 })
      return
    }
    mkdirSync(this.recordingsDir, { recursive: true, mode: 0o700 })
    chmodSync(this.recordingsDir, 0o700)
    const file = join(dir, "flow.db")
    this.db = new DatabaseSync(file)
    chmodSync(file, 0o600)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS dictations (
        id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, outcome TEXT NOT NULL, raw TEXT NOT NULL, text TEXT NOT NULL,
        message TEXT, app TEXT, seconds REAL NOT NULL, device TEXT, transcribe_ms REAL, total_ms REAL, result TEXT);
      CREATE INDEX IF NOT EXISTS dictations_created ON dictations (created_at DESC);
      CREATE TABLE IF NOT EXISTS dictionary (id INTEGER PRIMARY KEY, write TEXT NOT NULL, heard TEXT);
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, started_at INTEGER NOT NULL, seconds REAL NOT NULL, state TEXT NOT NULL, message TEXT,
        notes_state TEXT NOT NULL, notes_message TEXT, my_notes TEXT NOT NULL, speakers TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    createIndex(this.db)
  }

  close() { this.db.close() }

  audioPath(id: string) { return join(this.recordingsDir, `${id}.wav`) }

  // Settings

  getSettings(): Settings {
    const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS }
    for (const row of this.db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[]) {
      if (row.key in DEFAULT_SETTINGS) settings[row.key] = JSON.parse(row.value)
    }
    return settings as unknown as Settings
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
    this.indexDictation(record.id)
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
    const like = `%${query.trim().replace(/[\\%_]/g, "\\$&")}%`
    const rows = this.db.prepare(`
      SELECT * FROM dictations WHERE text LIKE ? ESCAPE '\\' OR raw LIKE ? ESCAPE '\\' OR app LIKE ? ESCAPE '\\'
      ORDER BY created_at DESC LIMIT ?`).all(like, like, like, limit) as unknown as Row[]
    return rows.map((row) => ({
      id: row.id, createdAt: row.created_at, outcome: row.outcome as Outcome, raw: row.raw, text: row.text,
      message: row.message, app: row.app, seconds: row.seconds, device: row.device, hasAudio: existsSync(this.audioPath(row.id)),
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
  orphans(): { id: string; path: string; createdAt: number }[] {
    return readdirSync(this.recordingsDir)
      .filter((file) => file.endsWith(".wav") && !this.has(file.slice(0, -4)))
      .map((file) => {
        const path = join(this.recordingsDir, file)
        return { id: file.slice(0, -4), path, createdAt: Math.round(statSync(path).birthtimeMs) }
      })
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
      INSERT INTO meetings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET title = excluded.title, seconds = excluded.seconds, state = excluded.state, message = excluded.message,
        notes_state = excluded.notes_state, notes_message = excluded.notes_message, my_notes = excluded.my_notes, speakers = excluded.speakers
    `).run(meeting.id, meeting.title, meeting.startedAt, meeting.seconds, meeting.state, meeting.message,
      meeting.notesState, meeting.notesMessage, meeting.myNotes, JSON.stringify(meeting.speakers))
  }

  meeting(id: string): Meeting | null {
    const row = this.db.prepare("SELECT * FROM meetings WHERE id = ?").get(id) as MeetingRow | undefined
    return row ? toMeeting(row) : null
  }

  meetings(query: string): Meeting[] {
    const like = `%${query.trim().replace(/[\\%_]/g, "\\$&")}%`
    return (this.db.prepare("SELECT * FROM meetings WHERE title LIKE ? ESCAPE '\\' OR my_notes LIKE ? ESCAPE '\\' ORDER BY started_at DESC")
      .all(like, like) as unknown as MeetingRow[]).map(toMeeting)
  }

  removeMeeting(id: string) {
    this.db.prepare("DELETE FROM meetings WHERE id = ?").run(id)
    removePassages(this.db, id)
  }

  // Search, for Claude

  indexMeeting(meeting: Meeting, passages: Passage[]) { savePassages(this.db, "meeting", meeting.id, meeting.startedAt, passages) }

  /** Builds the index from scratch when it is missing or was made by an older version. */
  rebuildIndex(passagesOf: (id: string) => Passage[]) {
    const { user_version: version } = this.db.prepare("PRAGMA user_version").get() as { user_version: number }
    if (version === INDEX_VERSION) return
    this.db.exec("BEGIN; DROP TABLE passages")
    createIndex(this.db)
    for (const { id } of this.db.prepare("SELECT id FROM dictations").all() as { id: string }[]) this.indexDictation(id)
    for (const meeting of this.meetings("")) this.indexMeeting(meeting, passagesOf(meeting.id))
    this.db.exec(`PRAGMA user_version = ${INDEX_VERSION}; COMMIT`)
  }

  search(options: SearchOptions) { return searchPassages(this.db, options) }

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
  notes_state: string; notes_message: string | null; my_notes: string; speakers: string
}

const toMeeting = (row: MeetingRow): Meeting => ({
  id: row.id, title: row.title, startedAt: row.started_at, seconds: row.seconds, state: row.state as MeetingState, message: row.message,
  notesState: row.notes_state as Meeting["notesState"], notesMessage: row.notes_message, myNotes: row.my_notes, speakers: JSON.parse(row.speakers) as Record<string, string>,
})
