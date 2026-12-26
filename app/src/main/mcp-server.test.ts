import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { afterAll, beforeAll, expect, it } from "vitest"
import { buildArchive } from "../../evals/archive"
import { createServer } from "./mcp-server"
import { terms } from "./search"
import { Store } from "./store"

let dir: string
let client: Client
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "flow-mcp-"))
  buildArchive(dir)
  const [near, far] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: "test", version: "1" })
  await createServer(dir).connect(far)
  await client.connect(near)
})
afterAll(async () => { await client.close(); rmSync(dir, { recursive: true }) })

const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args })
  return { text: (result.content as { text: string }[])[0]!.text, failed: result.isError === true }
}
const search = async (args: Record<string, unknown>) => (await call("search", args)).text
const refOf = (text: string, heading: string) => new RegExp(`([md]-[0-9a-f]{8}) \\| .*${heading}`).exec(text)![1]!

it("offers two read-only tools, small enough to always load", async () => {
  const { tools } = await client.listTools()
  expect(tools.map((tool) => tool.name)).toEqual(["search", "read"])
  expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true)
  expect(client.getInstructions()!.length).toBeLessThan(2048)
  expect(JSON.stringify(tools).length).toBeLessThan(6000)
})

it("finds a fact and leads to the lines where it was said", async () => {
  const found = await search({ query: "budget phase" })
  expect(found).toMatch(/36,000/)
  expect(found).toMatch(/42,000/)
  const line = Number(/36,000.*\n/.exec(found) && /\[lines (\d+)\]: First phase reduced/.exec(found)![1])
  const said = await call("read", { ref: refOf(found, "Harbor weekly"), lines: `${line - 1}-${line + 1}` })
  expect(said.text).toContain(`[${line}]`)
  expect(said.text).toContain("Daniel: We had to cut it. The first phase is thirty six thousand now")
})

it("word endings, other alphabets, app names and identifiers", async () => {
  expect(await search({ query: "retry uploading images" })).toContain("exponential backoff")
  expect(await search({ query: "запуска перенести" })).toContain("четырнадцатое января")
  expect(await search({ query: "move catch-up", app: "slack" })).toContain("Monday at eleven")
  expect(terms('what did "launch date" say about useAuth?')).toEqual(['"launch date"', '"useAuth"'])
  expect(terms('") OR (*')).toEqual(['"OR"'])
})

it("lists next steps across meetings in a date range", async () => {
  const steps = await search({ section: "next_steps", from: "2026-12-01", to: "2026-12-31" })
  expect(steps).toContain("Me: Record a prototype walkthrough for the board (due 17 December)")
  expect(steps).toContain("Me: Upload the receipts")
  expect(steps).toContain("Priya: Send the brand fonts")
  expect(steps).not.toContain("proposal")
})

it("answers stay small, whatever is asked", async () => {
  const wide = await search({ query: "landing page", limit: 25 })
  expect(wide.length).toBeLessThan(25_000)
  const usual = await search({ query: "landing page" })
  expect(usual.length).toBeLessThan(8000)
  expect(usual).toMatch(/Next page: offset 8/)
  const ref = refOf(await search({ query: "Harbor kickoff" }), "Harbor app kickoff")
  const all = (await call("read", { ref, lines: "1-420" })).text
  expect(all.length).toBeLessThan(13_000)
  expect(all).toMatch(/Continue with ref m-[0-9a-f]{8}, lines "\d+-420"/)
})

it("mistakes come back as advice", async () => {
  expect(await call("read", { ref: "Harbor" })).toMatchObject({ failed: true, text: expect.stringContaining("Refs come from search") })
  expect(await call("read", { ref: "m-00000000" })).toMatchObject({ failed: true, text: expect.stringContaining("Search again") })
  expect(await search({ query: "zeppelin" })).toContain("Try other words")
  expect(await call("search", { from: "2026-02-30" })).toMatchObject({ failed: true, text: expect.stringContaining("not a real date") })
})

it("respects the switches in Settings at once", async () => {
  const ref = refOf(await search({ query: "exponential backoff" }), "Dictated")
  const store = new Store(dir)
  store.updateSettings({ claudeDictations: false })
  expect(await search({ query: "exponential backoff" })).toContain("Nothing found")
  expect((await call("read", { ref })).failed).toBe(true)
  expect((await call("search", { in: "dictations" })).text).toContain("switched off")
  store.updateSettings({ claudeDictations: true })
  store.close()
})

it("cannot write, and forgets what was deleted", async () => {
  const before = readFileSync(join(dir, "flow.db"))
  await search({ query: "budget" })
  expect(readFileSync(join(dir, "flow.db")).equals(before)).toBe(true)
  const reader = new Store(dir, { readOnly: true })
  expect(() => reader.updateSettings({ claudeMeetings: false })).toThrow(/readonly/)
  reader.close()
  const store = new Store(dir)
  store.remove(store.list("cancelling five", 1)[0]!.id)
  store.close()
  expect(await search({ query: "cancelling subscriptions" })).not.toContain("cancelling five")
})
