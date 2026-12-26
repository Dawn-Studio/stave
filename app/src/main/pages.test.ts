import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, it } from "vitest"
import { pageResponse } from "./pages"

const dir = mkdtempSync(join(tmpdir(), "flow-"))
const pages = join(dir, "pages")
mkdirSync(pages)
writeFileSync(join(pages, "index.html"), "<p>hi")
writeFileSync(join(dir, "secret.html"), "no")
afterAll(() => rmSync(dir, { recursive: true }))

it("serves the pages with their type", async () => {
  const response = await pageResponse(pages, "own-flow://index/index.html")
  expect(response.headers.get("content-type")).toBe("text/html")
  expect(await response.text()).toBe("<p>hi")
})

it.each(["own-flow://index/none.html", "own-flow://index/..%2Fsecret.html", "own-flow://index/%2e%2e%2fsecret.html", "own-flow://index/", "own-flow://index/flow.db"])("refuses %s", async (url) => {
  expect((await pageResponse(pages, url)).status).toBe(404)
})
