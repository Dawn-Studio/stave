import { describe, expect, it } from "vitest"
import { applyDictionary, processTranscript, removeFillers } from "./text"

describe("removeFillers", () => {
  it.each([
    ["Um, refactor the hook, uh, and update the client.", "Refactor the hook, and update the client."],
    ["Fix the test. Uh, then open a PR.", "Fix the test. Then open a PR."],
    ["I think we should, um.", "I think we should."],
    ["Эм, проверь тесты.", "Проверь тесты."],
    ["Um.", ""],
  ])("%s", (input, output) => expect(removeFillers(input)).toBe(output))

  it.each([
    "The umbrella is human, uhuru.",
    "Never merge this without a review.",
    "UM is a university.",
    "3. Start the list at three. iPhone stays iPhone.",
    "use npm run dev. it works. e.g. this stays as it is",
  ])("leaves alone: %s", (input) => expect(removeFillers(input)).toBe(input))
})

describe("applyDictionary", () => {
  const entries = [
    { write: "useAuth", heard: "use auth" },
    { write: "TanStack Router", heard: null },
    { write: "Next.js", heard: null },
    { write: "Linear", heard: null },
    { write: "$&", heard: "dollar and" },
  ]
  it("replaces what was heard and fixes spelling", () => {
    expect(applyDictionary("The use auth hook uses tanStack router in next.js, linear order.", entries)).toBe(
      "The useAuth hook uses TanStack Router in Next.js, linear order.",
    )
  })
  it("only matches whole words", () => {
    expect(applyDictionary("reuse authentication", entries)).toBe("reuse authentication")
  })
  it("inserts replacements literally", () => expect(applyDictionary("dollar and", entries)).toBe("$&"))
})

it("keeps the transcript untouched when nothing applies", () => {
  const raw = "Um, never drop words. 4. Fourth item."
  expect(processTranscript(raw, { removeFillers: false }, [])).toBe(raw)
})
