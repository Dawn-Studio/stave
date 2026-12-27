// pnpm test:ui: uses the real pages with real clicks and keys, without showing a window. The app behind them is a
// stand-in with sample data, so nothing is recorded, pasted or deleted.
const { app, BrowserWindow } = require("electron")
const assert = require("node:assert/strict")
const { join } = require("node:path")
const { setTimeout: sleep } = require("node:timers/promises")

const tests = []
const test = (name, run, page = "index") => tests.push({ name, run, page })

/** Finds things as a person does: by the name that is shown or read out. */
const FIND = `(name, within = document) => [...within.querySelectorAll("button, input, textarea, [role=switch], [role=combobox]")]
  .find((item) => [item.getAttribute("aria-label"), item.textContent.trim(), item.labels?.[0]?.querySelector("span")?.textContent, item.labels?.[0]?.textContent].includes(name))`

async function open(page) {
  const window = new BrowserWindow({ show: false, width: 940, height: 660, webPreferences: { preload: join(__dirname, "screenshots-preload.cjs"), backgroundThrottling: false } })
  const errors = []
  window.webContents.on("console-message", (event) => { if (event.level === "error") errors.push(event.message) })
  await window.loadFile(join(__dirname, `../out/renderer/${page}.html`))
  window.webContents.focus()
  const run = (code) => window.webContents.executeJavaScript(code)
  const until = async (condition) => {
    for (let i = 0; i < 200; i++) { if (await run(`Boolean(${condition})`)) return; await sleep(10) }
    assert.fail(`did not happen: ${condition}`)
  }
  const ui = {
    run, until, errors, window,
    emit: (name, value) => window.webContents.send("emit", name, value),
    find: (name) => `(${FIND})(${JSON.stringify(name)})`,
    shows: (text) => until(`document.body.innerText.includes(${JSON.stringify(text)})`),
    hides: (text) => until(`!document.body.innerText.includes(${JSON.stringify(text)})`),
    click: async (name) => { await until(ui.find(name)); await run(`${ui.find(name)}.click()`) },
    focus: async (name) => { await until(ui.find(name)); await run(`${ui.find(name)}.focus()`) },
    /** The real input of Chromium, so focus, Enter on a button and form submission behave as they do for a user. */
    key: async (keyCode) => {
      window.webContents.sendInputEvent({ type: "keyDown", keyCode })
      if (keyCode === "Enter") window.webContents.sendInputEvent({ type: "char", keyCode: "\r" })
      window.webContents.sendInputEvent({ type: "keyUp", keyCode })
      await sleep(40)
    },
    type: async (name, text) => { await ui.focus(name); await run(`document.activeElement.select()`); await window.webContents.insertText(text) },
    /** What the page asked the app to do since the last look. Reading does not count. */
    asked: async () => {
      await sleep(60)
      const calls = await run("sample.calls()")
      await run("sample.forget()")
      return calls.filter(([call]) => !/^(get|list)/.test(call))
    },
    go: async (page) => { await run(`document.querySelector('[data-page="${page}"]').click()`); await until(`document.querySelector("main h1")?.textContent.toLowerCase() === "${page}"`) },
    /** The sample meeting, with these changes. */
    meeting: async (change = {}) => {
      window.webContents.send("sample", { ...require("./sample-meeting.json"), ...change })
      await ui.go("meetings")
      await until(`document.querySelector("main .scroll > button")`)
      await run(`document.querySelector("main .scroll > button").click()`)
      await until(ui.find("Back to meetings"))
    },
  }
  if (page === "index") await until(`document.querySelector("main h1")`)
  return ui
}

// History

test("deleting a dictation asks first, and Esc keeps it", async (ui) => {
  await ui.until("document.querySelector('article')")
  await ui.focus("Delete")
  await ui.key("Enter")
  assert.deepEqual(await ui.asked(), [])
  await ui.key("Escape")
  await ui.until("document.activeElement.getAttribute('aria-label') === 'Delete'")
  assert.deepEqual(await ui.asked(), [])
  await ui.key("Enter")
  await ui.key("Enter")
  assert.deepEqual(await ui.asked(), [["removeDictation", "1"]])
  await ui.until("document.activeElement === document.querySelectorAll('article')[1].querySelector('[aria-label=\"Delete\"]')")
})

test("copies the words that are shown", async (ui) => {
  await ui.click("Copy")
  await ui.click("Show exact words")
  await ui.click("Copy")
  const [[, final], [, exact]] = await ui.asked()
  assert.match(final, /^Refactor the useAuth hook/)
  assert.match(exact, /^Um, refactor the use auth hook/)
})

test("a recording without text can be transcribed again", async (ui) => {
  await ui.shows("The speech model is not loaded")
  await ui.run(`${ui.find("Transcribe again").replace(/\)$/, "")}, document.querySelectorAll("article")[2]).click()`)
  assert.deepEqual(await ui.asked(), [["retry", "3"]])
})

test("search shows only what matches", async (ui) => {
  await ui.type("Search history", "tomorrow")
  await ui.until("document.querySelectorAll('article').length === 1")
  await ui.type("Search history", "nowhere to be found")
  await ui.shows("Nothing matches")
})

// Meetings

test("a meeting found by its words opens at the line that was found", async (ui) => {
  await ui.go("meetings")
  await ui.type("Search meetings", "TERMS")
  ui.window.webContents.send("sample", require("./sample-meeting.json"))
  await ui.run("document.querySelector('main .scroll > button').click()")
  await ui.until("document.activeElement.id === 'line-4'")
  assert.match(await ui.run("document.activeElement.textContent"), /approve the terms/)
})

test("a meeting opened without a search shows its notes, and a source leads to its line", async (ui) => {
  await ui.meeting()
  await ui.shows("Next steps")
  await ui.run(`document.querySelector('[aria-label$="show in transcript"]').click()`)
  await ui.until("document.activeElement.id.startsWith('line-')")
})

test("a correction is saved once with Enter, and not at all with Esc", async (ui) => {
  await ui.meeting()
  await ui.click("transcript")
  const edit = async (text, key) => {
    await ui.run(`document.querySelector('#line-2 [aria-label^="Correct"]').click()`)
    await ui.until("document.activeElement.matches('#line-2 textarea, #line-2 input')")
    await ui.run("document.activeElement.select()")
    await ui.window.webContents.insertText(text)
    await ui.key(key)
  }
  await edit("Never said", "Escape")
  assert.deepEqual(await ui.asked(), [])
  await edit("Hello both.", "Enter")
  assert.deepEqual(await ui.asked(), [["correctLine", "m1", 1, "Hello both."]])
})

test("a meeting is deleted only after a second click, and never while it is worked on", async (ui) => {
  await ui.meeting()
  await ui.click("Delete")
  assert.deepEqual(await ui.asked(), [])
  await ui.click("Delete meeting")
  assert.deepEqual(await ui.asked(), [["removeMeeting", "m1"]])
  await ui.click("Back to meetings")
  await ui.meeting({ state: "processing" })
  assert.equal(await ui.run(`${ui.find("Delete")}.disabled`), true)
})

test("my notes are saved with every change", async (ui) => {
  await ui.go("meetings")
  ui.emit("record")
  await ui.type("My notes", "ask about the budget")
  assert.deepEqual((await ui.asked()).at(-1), ["updateMeeting", "m0", { myNotes: "ask about the budget" }])
})

test("one meeting can be kept from Claude while it is recorded", async (ui) => {
  await ui.go("meetings")
  ui.emit("record")
  await ui.click("Send the transcript to Claude for notes when it ends")
  assert.deepEqual(await ui.asked(), [["updateMeeting", "m0", { autoNotes: false }]])
  await ui.click("Stop")
  assert.deepEqual(await ui.asked(), [["stopMeeting"]])
})

test("notes that could not be written say why and can be tried again", async (ui) => {
  await ui.meeting({ notes: null, notesState: "failed", notesMessage: "limit reached" })
  await ui.shows("The notes could not be written. limit reached")
  await ui.click("Write notes with Claude")
  assert.deepEqual(await ui.asked(), [["writeNotes", "m1"]])
})

// Settings

for (const [label, key] of [["Let Claude search meetings", "claudeMeetings"], ["Let Claude search dictations", "claudeDictations"], ["Write notes when a meeting ends", "autoNotes"]]) {
  test(`“${label}” switches exactly that`, async (ui) => {
    await ui.go("settings")
    const before = (await ui.run("flow.getSettings()"))[key]
    await ui.click(label)
    assert.deepEqual(await ui.asked(), [["updateSettings", { [key]: !before }]])
    await ui.until(`${ui.find(label)}.getAttribute("aria-checked") === "${!before}"`)
  })
}

test("a new hotkey is added to the others, and the last one cannot be removed", async (ui) => {
  await ui.go("settings")
  await ui.click("Add")
  assert.deepEqual(await ui.asked(), [["chooseHotkey", "dictate"]])
  ui.emit("hotkeyChoice", { state: "rejected", text: "⌘ C is used for copying" })
  await ui.shows("⌘ C is used for copying")
  const chosen = { modifiers: ["option"], key: 49, label: "⌥ Space" }
  ui.emit("hotkeyChoice", { state: "done", hotkey: chosen })
  const [[, { hotkeys }]] = (await ui.asked()).filter(([call]) => call === "updateSettings")
  assert.deepEqual(hotkeys.map((hotkey) => hotkey.label), ["Right Option ⌥", "Fn ⇧", "⌥ Space"])
  await ui.click("Remove ⌥ Space")
  await ui.click("Remove Fn ⇧")
  await ui.hides("⌥ Space")
  assert.equal(await ui.run(`Boolean(${ui.find("Remove Right Option ⌥")})`), false)
})

test("leaving Settings while choosing a hotkey gives the keyboard back", async (ui) => {
  await ui.go("settings")
  await ui.click("Add")
  await ui.go("history")
  assert.deepEqual((await ui.asked()).map(([call]) => call), ["chooseHotkey", "stopChoosingHotkey"])
})

// Dictionary

test("a word is added with Enter, an empty one is not", async (ui) => {
  await ui.go("dictionary")
  await ui.type("Write", "   ")
  await ui.key("Enter")
  assert.deepEqual(await ui.asked(), [])
  await ui.type("Write", "TanStack")
  await ui.type("When it hears (optional)", "ten stack")
  await ui.key("Enter")
  assert.deepEqual(await ui.asked(), [["addDictionary", "TanStack", "ten stack"]])
  await ui.until(`${ui.find("Write")}.value === ""`)
})

// What is missing before the app can work

test("says what is missing, and leads to it", async (ui) => {
  assert.equal(await ui.run("document.querySelector('[aria-label=Setup]').childElementCount"), 0)
  ui.emit("status", { microphone: "denied", insertion: "denied" })
  await ui.shows("Microphone access is off.")
  await ui.shows("Accessibility access is needed")
  await ui.click("Open System Settings")
  assert.deepEqual(await ui.asked(), [["requestPermission", "microphone"]])
  await ui.go("meetings")
  assert.equal(await ui.run(`${ui.find("Record meeting")}.disabled`), true)
})

// The pill

test("the pill shows words only while they belong to this dictation", async (ui) => {
  ui.emit("pill", { kind: "recording", handsFree: false })
  await ui.until("document.querySelector('[role=status]')")
  ui.emit("live", { text: "first words", tentative: 1 })
  await ui.shows("first words")
  ui.emit("pill", { kind: "transcribing", loading: false })
  await ui.shows("Transcribing")
  await ui.shows("first words")
  ui.emit("pill", { kind: "recording", handsFree: false })
  await ui.hides("first words")
  ui.emit("pill", { kind: "message", tone: "error", text: "No sound" })
  await ui.shows("No sound")
  ui.emit("pill", { kind: "hidden" })
  await ui.until("!document.querySelector('[role=status]')")
}, "pill")

app.setPath("userData", join(app.getPath("temp"), "stave-interface-tests"))
app.on("window-all-closed", () => {})
app.dock?.hide()
app.whenReady().then(async () => {
  const wanted = tests.filter(({ name }) => name.includes(process.argv[2] ?? ""))
  let failed = 0
  for (const { name, run, page } of wanted) {
    const ui = await open(page)
    try {
      await run(ui)
      assert.deepEqual(ui.errors, [], "the page reported errors")
      console.log(`ok   ${name}`)
    } catch (error) {
      failed += 1
      console.log(`FAIL ${name}\n     ${error.message.replaceAll("\n", "\n     ")}`)
    }
    ui.window.destroy()
  }
  console.log(`${wanted.length - failed} of ${wanted.length} interface tests passed`)
  app.exit(failed || !wanted.length ? 1 : 0)
}).catch((error) => { console.error(error); app.exit(1) })
