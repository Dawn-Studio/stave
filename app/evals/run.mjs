// `pnpm eval`: real Claude answers questions about a made-up archive through the MCP server, using your Claude login.
import { spawn, execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const MODEL = process.argv[2] ?? "sonnet"
const only = process.argv[3]
const TASKS = [
  ["budget", "What is the current first-phase budget for Harbor, and did it change?", /36[.,\s]?(000|k)/i, /42[.,\s]?(000|k)/i],
  ["todo", "It is 16 December 2026. What do I personally still have to do from my meetings this month?", /walkthrough/i, /receipts/i],
  ["paraphrase", "Why were Harbor's customers abandoning registration?", /phone/i],
  ["prompt", "Find the prompt where I asked an agent to make uploading pictures more robust, and give me its exact text.", /three times with exponential backoff/i, /Don['’]t touch the database schema/i],
  ["quote", "What did Marta say, word for word, about the brand colour?", /don['’]t touch the purple/i],
  ["russian", "When did Oleh want to move the launch to?", /14(th)?\b.*Jan|Jan\w*\s+14/i],
  ["tax", "What did the accountant say about the laptop?", /(31(st)?|thirty[- ]first)\b.*Dec|Dec\w*\s+31/i],
  ["slack", "When did I ask Lena to move our catch-up to?", /Monday/i, /11|eleven/i],
  ["absent", "What did we decide with Harbor about push notifications?", /\b(no|not|nothing|any|didn['’]t|couldn['’]t)\b/i],
  ["login", "How will people log in to the Harbor app, and who agreed to that?", /magic link/i],
].filter(([name]) => !only || only.split(",").includes(name))

const dir = mkdtempSync(join(tmpdir(), "own-flow-eval-"))
const work = mkdtempSync(join(tmpdir(), "own-flow-eval-cwd-"))
execFileSync("npx", ["vitest", "run", "--config", "evals/vitest.config.ts"], { env: { ...process.env, OWN_FLOW_EVAL: dir }, stdio: "pipe" })
const config = { mcpServers: { "own-flow": { command: createRequire(import.meta.url)("electron"), args: [resolve("out/main/mcp.js")], env: { ELECTRON_RUN_AS_NODE: "1", OWN_FLOW_DATA: dir } } } }

function ask([name, question, ...expected]) {
  return new Promise((done) => {
    const started = Date.now()
    const child = spawn("claude", ["-p", question, "--model", MODEL, "--mcp-config", JSON.stringify(config), "--strict-mcp-config", "--setting-sources", "", "--tools", "", "--allowedTools", "mcp__own-flow__search,mcp__own-flow__read", "--no-session-persistence", "--output-format", "stream-json", "--verbose"], { cwd: work, stdio: ["ignore", "pipe", "pipe"], timeout: 100_000 })
    let output = "", errors = ""
    child.stdout.on("data", (data) => { output += data })
    child.stderr.on("data", (data) => { errors += data })
    child.on("close", () => {
      const events = output.split("\n").filter(Boolean).map((line) => JSON.parse(line))
      const blocks = events.flatMap((event) => Array.isArray(event.message?.content) ? event.message.content : [])
      const calls = blocks.filter((block) => block.type === "tool_use").map((block) => `${block.name.split("__").pop()} ${JSON.stringify(block.input)}`)
      const read = blocks.filter((block) => block.type === "tool_result").reduce((sum, block) => sum + JSON.stringify(block.content).length, 0)
      const answer = events.find((event) => event.type === "result")?.result ?? errors.slice(0, 300)
      done({ name, passed: expected.every((pattern) => pattern.test(answer)), calls, tokens: Math.round(read / 4), seconds: Math.round((Date.now() - started) / 1000), answer })
    })
  })
}
const results = await Promise.all(TASKS.map(ask))
for (const { name, passed, calls, tokens, seconds, answer } of results) {
  console.log(`${passed ? "PASS" : "FAIL"} ${name}: ${calls.length} calls, about ${tokens} tokens read, ${seconds} s`)
  for (const call of calls) console.log(`     ${call}`)
  if (!passed || process.env.VERBOSE) console.log(`     > ${answer.replace(/\n+/g, "\n       ")}`)
}
console.log(`${results.filter((result) => result.passed).length} of ${results.length} right with ${MODEL}, ${Math.round(results.reduce((sum, result) => sum + result.tokens, 0) / results.length)} tokens read on average`)
for (const folder of [dir, work]) rmSync(folder, { recursive: true })
