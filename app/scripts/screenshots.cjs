// electron scripts/screenshots.cjs <output folder> [light|dark|themes]: pictures of every theme and page, without
// showing a window. Each one is also checked with axe for accessibility, and problems make it fail. Without a part it
// takes all of them; the parts can run at the same time.
const { app, BrowserWindow, nativeTheme } = require("electron")
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs")
const { join, resolve } = require("node:path")
const { setTimeout: sleep } = require("node:timers/promises")

const axe = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8")
const problems = new Set()
const out = resolve(process.argv[2])
const part = process.argv[3]
if (part) app.setPath("userData", join(app.getPath("temp"), `own-flow-pictures-${part}`))
mkdirSync(out, { recursive: true })
const open = async (page, options) => {
  const window = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, "screenshots-preload.cjs"), backgroundThrottling: false }, ...options })
  window.webContents.on("console-message", (event) => console.log("console:", event.message))
  await window.loadFile(join(__dirname, `../out/renderer/${page}.html`))
  const run = (code) => window.webContents.executeJavaScript(code)
  /** Waits until this is true on the page, instead of hoping that it is by now. */
  const until = async (condition) => {
    for (let i = 0; i < 300; i++) { if (await run(`Boolean(${condition})`)) return; await sleep(20) }
    throw new Error(`Did not happen on ${page}: ${condition}`)
  }
  // A hidden window can hand out an old frame: draw it again until two pictures in a row are the same.
  const save = async (name) => {
    let before = null
    for (let i = 0; i < 20; i++) {
      await run("document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(0)))))")
      window.webContents.invalidate()
      await sleep(120)
      const picture = (await window.webContents.capturePage()).toPNG()
      if (before?.equals(picture)) break
      before = picture
    }
    writeFileSync(join(out, `${name}.png`), before)
    const found = await run(`axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"], rules: { "landmark-one-main": { enabled: ${page === "index"} }, "page-has-heading-one": { enabled: ${page === "index"} }, region: { enabled: ${page === "index"} } } })
      .then((result) => result.violations.flatMap((rule) => rule.nodes.map((node) => rule.id + ": " + node.html.slice(0, 160) + " | " + (node.any[0]?.message ?? node.failureSummary).slice(0, 200))))`)
    for (const problem of found) problems.add(`${name} ${problem}`)
  }
  await until("document.getElementById('root').childElementCount || document.body.dataset.window === 'pill'")
  await window.webContents.executeJavaScript(`${axe};0`)
  return { window, save, run, until, emit: (name, value) => window.webContents.send("emit", name, value) }
}

async function pages(look) {
  nativeTheme.themeSource = look
  const main = await open("index", { width: 940, height: 660, titleBarStyle: "hiddenInset" })
  const go = async (page) => {
    await main.run(`document.querySelector('[data-page="${page}"]').click()`)
    await main.until(`document.querySelector("main h1")?.textContent.toLowerCase() === "${page}"`)
  }
  await go("history")
  await main.save(`${look}-history`)
  for (const page of ["dictionary", "settings"]) {
    await go(page)
    await main.save(`${look}-${page}`)
  }
  await main.run(`document.querySelector("main .scroll").scrollTo(0, 1e6)`)
  await main.save(`${look}-settings-end`)
  main.window.webContents.send("sample", require("./sample-meeting.json"))
  await go("meetings")
  await main.until(`document.querySelector("main .scroll > button")`)
  await main.save(`${look}-meetings`)
  await main.run(`document.querySelector("main .scroll > button").click()`)
  await main.until(`document.querySelector("main section h2")`)
  await main.save(`${look}-meeting-notes`)
  await main.run(`document.querySelector('[aria-label^="Correct"]').click()`)
  await main.save(`${look}-meeting-correct`)
  await main.run(`document.querySelector('[aria-label$="show in transcript"]').click()`)
  await main.until(`document.activeElement.id.startsWith("line-")`)
  await main.save(`${look}-meeting-transcript`)
  await main.run(`document.querySelector('[aria-label="Back to meetings"]').click()`)
  main.emit("record")
  await main.until(`document.querySelector('[aria-label="My notes"]')`)
  main.emit("meetingLevel", { mic: 0.05, system: 0.12 })
  await main.save(`${look}-meeting-recording`)
  main.emit("status", { microphone: "unknown", insertion: "denied" })
  await go("history")
  await main.save(`${look}-setup`)

  const pill = await open("pill", { width: 620, height: 170, frame: false, transparent: true })
  pill.emit("pill", { kind: "recording", handsFree: false })
  await sleep(100)
  pill.emit("live", { text: "Refactor the useAuth hook so it reads the session from TanStack Router context, add a test for the expired token case, and do not change the public interface without asking me first", tentative: 3 })
  await pill.save(`${look}-pill-live`)
  const states = {
    recording: { kind: "recording", handsFree: false }, handsfree: { kind: "recording", handsFree: true }, note: { kind: "recording", handsFree: false, note: "Microphone changed to MacBook Pro" }, transcribing: { kind: "transcribing", loading: false }, loading: { kind: "transcribing", loading: true },
    message: { kind: "message", tone: "info", text: "You switched apps. ⌃⌥V pastes it here" }, error: { kind: "message", tone: "error", text: "No sound from MacBook Pro Microphone" },
  }
  for (const [name, state] of Object.entries(states)) {
    pill.emit("pill", state)
    await sleep(100)
    for (let i = 0; i < 15; i++) pill.emit("level", 0.2 + 0.7 * Math.abs(Math.sin(i * 1.3)))
    await pill.save(`${look}-pill-${name}`)
  }
  // The smallest window, and a page with nothing in it.
  main.window.setContentSize(720, 480)
  await go("settings")
  await main.save(`${look}-narrow`)
  // Text at twice the size in a normal window leaves this much room.
  main.window.setContentSize(470, 330)
  for (const page of ["history", "meetings", "settings"]) {
    await go(page)
    await main.save(`${look}-zoomed-${page}`)
  }
  main.window.setContentSize(720, 480)
  main.emit("status", { running: false })
  await main.until(`document.querySelector("main section[aria-label=Setup] p")?.textContent.startsWith("The recorder")`)
  main.emit("empty")
  await go("history")
  await main.save(`${look}-empty`)
  main.window.destroy()
  pill.window.destroy()
}

app.on("window-all-closed", () => {})
app.dock?.hide()
async function themes() {
  const main = await open("index", { width: 940, height: 660, titleBarStyle: "hiddenInset" })
  for (const theme of ["dawn", "modern-minimal", "vercel", "graphite", "claude", "t3-chat", "cosmic-night"]) {
    await main.run(`flow.updateSettings({ theme: "${theme}" }), 0`)
    for (const appearance of ["light", "dark"]) {
      nativeTheme.themeSource = appearance
      await main.save(`${theme}-${appearance}`)
    }
  }
  main.window.destroy()
}

app.whenReady().then(async () => {
  if (!part || part === "themes") await themes()
  for (const look of ["light", "dark"]) if (!part || part === look) await pages(look)
  console.log(problems.size ? [...problems].join("\n") : "axe found no accessibility problems")
  app.exit(problems.size ? 1 : 0)
}).catch((error) => { console.error(error); app.exit(1) })
