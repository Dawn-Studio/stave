import { expect, it } from "vitest"
import { byteRange } from "./audio-response"
import { requestArguments } from "./schemas"

const ID = "0F8FAD5B-D9CB-469F-A165-70867728950E"

it("refuses ids that could name another file, and settings that do not exist", () => {
  const ok = (name: keyof typeof requestArguments, ...args: unknown[]) => requestArguments[name].safeParse(args).success
  expect(ok("removeMeeting", ID)).toBe(true)
  for (const id of ["", "..", "../..", `${ID}/..`, ID.toLowerCase(), 5, null]) expect(ok("removeMeeting", id)).toBe(false)
  expect(ok("updateSettings", { theme: "dawn" })).toBe(true)
  for (const change of [{ theme: "x" }, { hotkeys: [] }, { indexVersion: 0 }, { audioDays: -1 }, null]) expect(ok("updateSettings", change)).toBe(false)
  expect(ok("updateMeeting", ID, { state: "ready" })).toBe(false)
  expect(ok("getStats", "extra")).toBe(false)
})

it("reads byte ranges", () => {
  expect(byteRange(null, 100)).toBeNull()
  expect(byteRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 })
  expect(byteRange("bytes=10-500", 100)).toEqual({ start: 10, end: 99 })
  expect(byteRange("bytes=-20", 100)).toEqual({ start: 80, end: 99 })
  for (const header of ["bytes=100-", "bytes=9-3", "bytes=0-"]) expect(byteRange(header, header === "bytes=0-" ? 0 : 100)).toBe("invalid")
})
