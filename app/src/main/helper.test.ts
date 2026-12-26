import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { Helper } from "./helper"

const dir = mkdtempSync(join(tmpdir(), "flow-"))
let helper: Helper
const run = (script: string) => {
  const path = join(dir, "helper")
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o700)
  helper = new Helper(path)
  return helper
}
afterEach(() => { helper.stop(); rmSync(join(dir, "helper"), { force: true }); vi.restoreAllMocks() })

it("hands on messages, and skips what it does not understand without quoting it", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const events: unknown[] = []
  run(`echo 'my secret words'; echo '{"event":"started"}'; read line; echo "{\\"event\\":\\"notice\\",\\"message\\":\\"$(echo "$line" | wc -c | tr -d ' ')\\"}"`).on("event", (event) => events.push(event))
  helper.start()
  expect(helper.send({ cmd: "status" })).toBe(true)
  await vi.waitFor(() => expect(events).toEqual([{ event: "started" }, { event: "notice", message: "17" }]))
  expect(errors.mock.calls.join()).not.toContain("secret")
})

it("waits longer each time before it starts a helper that keeps stopping", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const waits = vi.spyOn(globalThis, "setTimeout")
  const exits = vi.fn()
  run("exit 1").on("exit", exits)
  helper.start()
  await vi.waitFor(() => expect(exits).toHaveBeenCalledTimes(2), 3000)
  expect(waits.mock.calls.map(([, delay]) => delay).filter((delay) => delay! >= 1000 && delay! < 3000)).toEqual([1000, 2000])
  expect(helper.send({ cmd: "status" })).toBe(false)
})
