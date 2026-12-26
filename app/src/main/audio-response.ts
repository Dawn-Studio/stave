import { createReadStream, statSync } from "node:fs"
import { Readable } from "node:stream"

/** The bytes a Range header asks for: null for all of them, "invalid" when the file has no such bytes. */
export function byteRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? []
  if (!from && !to) return null
  const start = from ? Number(from) : Math.max(0, size - Number(to))
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1
  return start < size && start <= end ? { start, end } : "invalid"
}

/** Ranges let the player jump inside an hour-long meeting. */
export function audioResponse(path: string, type: string, header: string | null): Response {
  const size = statSync(path).size
  const range = byteRange(header, size)
  if (range === "invalid") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } })
  const { start, end } = range ?? { start: 0, end: size - 1 }
  return new Response(size ? Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream : null, {
    status: range ? 206 : 200,
    headers: {
      "content-type": type, "accept-ranges": "bytes", "content-length": String(end - start + 1), "access-control-allow-origin": "*",
      ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    },
  })
}
