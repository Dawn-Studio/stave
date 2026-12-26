// electron scripts/screenshots.cjs <output folder> [light|dark|themes]: pictures of every theme and page, without
// showing a window. Without a part it takes all of them; the parts can run at the same time.
const { app, BrowserWindow, nativeTheme } = require("electron")
const { mkdirSync, writeFileSync } = require("node:fs")
const { join, resolve } = require("node:path")
const { setTimeout: sleep } = require("node:timers/promises")

const out = resolve(process.argv[2])
const part = process.argv[3]
if (part) app.setPath("userData", join(app.getPath("temp"), `own-flow-pictures-${part}`))
mkdirSync(out, { recursive: true })
const open = async (page, options) => {
  const window = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, "screenshots-preload.cjs"), backgroundThrottling: false }, ...options })
  window.webContents.on("console-message", (event) => console.log("console:", event.message))
  await window.loadFile(join(__dirname, `../out/renderer/${page}.html`))
  await sleep(300)
  const save = async (name) => { await sleep(300); writeFileSync(join(out, `${name}.png`), (await window.webContents.capturePage()).toPNG()) }
  return { window, save, run: (code) => window.webContents.executeJavaScript(code), emit: (name, value) => window.webContents.send("emit", name, value) }
}

async function pages(look) {
  nativeTheme.themeSource = look
  const main = await open("index", { width: 940, height: 660, titleBarStyle: "hiddenInset" })
  for (const page of ["dictionary", "settings"]) {
    await main.run(`document.querySelector('[data-page="${page}"]').click()`)
    await main.save(`${look}-${page}`)
  }
  await main.run(`document.querySelector("main .scroll").scrollTo(0, 1e6)`)
  await main.save(`${look}-settings-end`)
  main.window.webContents.send("sample", require("./sample-meeting.json"))
  await main.run(`document.querySelector('[data-page="meetings"]').click()`)
  await main.save(`${look}-meetings`)
  await main.run(`document.querySelector("main .scroll > button").click()`)
  await main.save(`${look}-meeting-notes`)
  await main.run(`document.querySelectorAll("main [aria-pressed]")[1].click()`)
  await main.save(`${look}-meeting-transcript`)
  await main.run(`document.querySelector('[aria-label="Back to meetings"]').click()`)
  main.emit("record")
  await sleep(200)
  main.emit("meetingLevel", { mic: 0.05, system: 0.12 })
  await main.save(`${look}-meeting-recording`)
  main.emit("status", { microphone: "unknown", insertion: "denied" })
  await main.run(`document.querySelector('[data-page="history"]').click()`)
  await main.save(`${look}-setup`)

  const pill = await open("pill", { width: 620, height: 170, frame: false, transparent: true })
  pill.emit("pill", { kind: "recording", handsFree: false })
  await sleep(100)
  pill.emit("live", { text: "Refactor the useAuth hook so it reads the session from TanStack Router context, add a test for the expired token case, and do not change the public interface without asking me first", tentative: 3 })
  await pill.save(`${look}-pill-live`)
  const states = {
    recording: { kind: "recording", handsFree: false }, handsfree: { kind: "recording", handsFree: true }, transcribing: { kind: "transcribing", loading: false }, loading: { kind: "transcribing", loading: true },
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
  await main.run(`document.querySelector('[data-page="settings"]').click()`)
  await main.save(`${look}-narrow`)
  main.emit("empty")
  await main.run(`document.querySelector('[data-page="history"]').click()`)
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
  app.exit(0)
})
