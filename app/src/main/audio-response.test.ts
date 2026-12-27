import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { audioResponse, byteRange } from "./audio-response"

it("serves the part of a recording that the player asks for", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stave-audio-"))
  const path = join(dir, "a.wav")
  writeFileSync(path, "0123456789")
  const part = audioResponse(path, "audio/wav", "bytes=2-5")
  expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 2-5/10", "2345"])
  expect(await audioResponse(path, "audio/wav", null).text()).toBe("0123456789")
  expect(audioResponse(path, "audio/wav", "bytes=50-").status).toBe(416)
  writeFileSync(path, "")
  expect(await audioResponse(path, "audio/wav", null).text()).toBe("")
  rmSync(dir, { recursive: true })
})

it("reads byte ranges", () => {
  expect(byteRange(null, 100)).toBeNull()
  expect(byteRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 })
  expect(byteRange("bytes=10-500", 100)).toEqual({ start: 10, end: 99 })
  expect(byteRange("bytes=-20", 100)).toEqual({ start: 80, end: 99 })
  for (const header of ["bytes=100-", "bytes=9-3", "bytes=0-"]) expect(byteRange(header, header === "bytes=0-" ? 0 : 100)).toBe("invalid")
})
