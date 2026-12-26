import { readFile } from "node:fs/promises"
import { extname, join, sep } from "node:path"

/** The windows load their pages from own-flow://index and own-flow://pill. file:// would give a page more rights than it needs. */
export const PAGES = "own-flow"

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml" }

/** A file of the interface, and never one outside its folder. */
export async function pageResponse(folder: string, url: string): Promise<Response> {
  const path = join(folder, decodeURIComponent(new URL(url).pathname))
  const type = TYPES[extname(path)]
  if (!type || !path.startsWith(folder + sep)) return new Response(null, { status: 404 })
  try { return new Response(new Uint8Array(await readFile(path)), { headers: { "content-type": type } }) } catch { return new Response(null, { status: 404 }) }
}
