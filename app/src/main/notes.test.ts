import type { Meeting } from "@shared/types"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { CLAUDE_ARGUMENTS, writeNotes } from "./notes"

// A stand-in for Claude Code: a real program that is started, reads the transcript and answers.

const MEETING: Meeting = {
  id: "M", title: "Untitled meeting", startedAt: 0, seconds: 60, state: "ready", message: null, notesState: "none", notesMessage: null,
  myNotes: "launch date?", speakers: { 1: "Priya" }, autoNotes: true,
}
const LINES = [{ speaker: "me", start: 0, end: 2, text: "The secret launch is on Thursday." }, { speaker: "1", start: 3, end: 4, text: "Agreed." }]
const NOTES = { title: "Launch", summary: " It moves. ", topics: [], decisions: [{ text: "Thursday", lines: [2, 1, 1, 99] }], nextSteps: [], questions: [] }

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "stave-claude-")) })
afterEach(() => rmSync(dir, { recursive: true }))

const claude = (script: string) => {
  const path = join(dir, "claude")
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o755)
  return path
}
const answer = (value: unknown) => {
  writeFileSync(join(dir, "answer.json"), JSON.stringify(value))
  return claude(`cat > "${dir}/input"; printf '%s\\n' "$@" > "${dir}/arguments"; cat "${dir}/answer.json"`)
}
const write = (path: string | undefined, timeout?: number) => writeNotes(MEETING, LINES, timeout, path)

it("gives Claude the transcript as input, never as an argument that other programs can see", async () => {
  await write(answer({ structured_output: NOTES }))
  expect(readFileSync(join(dir, "input"), "utf8")).toContain("The secret launch is on Thursday.")
  expect(readFileSync(join(dir, "arguments"), "utf8")).toBe(`${CLAUDE_ARGUMENTS.join("\n")}\n`)
  expect(CLAUDE_ARGUMENTS.join()).not.toContain("secret")
})

it("drops sources that do not exist", async () => {
  expect(await write(answer({ structured_output: NOTES }))).toMatchObject({ summary: "It moves.", decisions: [{ text: "Thursday", lines: [1, 2] }] })
})

it("says what Claude said when it refuses", async () => {
  await expect(write(answer({ is_error: true, result: "Usage limit reached" }))).rejects.toThrow("Usage limit reached")
  await expect(write(answer({ result: "" }))).rejects.toThrow("no notes")
})

it("does not take notes in the wrong form", async () => {
  await expect(write(answer({ structured_output: { ...NOTES, decisions: "Thursday" } }))).rejects.toThrow("wrong form")
})

it("explains a Claude that is not signed in, stops or is missing", async () => {
  await expect(write(claude("echo 'Please run claude auth login' >&2; exit 1"))).rejects.toThrow("claude auth login")
  // It closes before it has read anything.
  await expect(write(claude("exit 3"))).rejects.toThrow("without an answer (3)")
  await expect(write(join(dir, "gone"))).rejects.toThrow("ENOENT")
})

it("stops a Claude that never answers", async () => {
  await expect(write(claude(`exec sleep 20`), 300)).rejects.toThrow("timeout")
  expect(existsSync(dir)).toBe(true)
})
