import { describe, expect, it } from "vitest"
import { dictionaryReplacer, processTranscript, removeFillers } from "./text"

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

describe("dictionaryReplacer", () => {
  const entries = [
    { write: "useAuth", heard: "use auth" },
    { write: "TanStack Router", heard: null },
    { write: "Next.js", heard: null },
    { write: "Linear", heard: null },
    { write: "$&", heard: "dollar and" },
  ]
  it("replaces what was heard and fixes spelling", () => {
    expect(dictionaryReplacer(entries)("The use auth hook uses tanStack router in next.js, linear order.")).toBe(
      "The useAuth hook uses TanStack Router in Next.js, linear order.",
    )
  })
  it("only matches whole words", () => {
    expect(dictionaryReplacer(entries)("reuse authentication")).toBe("reuse authentication")
  })
  it("inserts replacements literally", () => expect(dictionaryReplacer(entries)("dollar and")).toBe("$&"))
})

it("keeps the transcript untouched when nothing applies", () => {
  const raw = "Um, never drop words. 4. Fourth item."
  expect(processTranscript(raw, { removeFillers: false }, [])).toBe(raw)
})

it.each([
  ["Um, open app.tsx vs. main.tsx", "Open app.tsx vs. main.tsx"],
  ["So um we ship v2. iPhone first.", "So we ship v2. iPhone first."],
  ["Um, .NET is next.", ".NET is next."],
  ["Ship it, um. uh, then rest.", "Ship it. Then rest."],
  ["Done. Um. Uh. Next one.", "Done. Next one."],
])("touches nothing but the filler: %s", (input, output) => expect(removeFillers(input)).toBe(output))

it("does not take ordinary words for acronyms", () => {
  const entries = [{ write: "IT", heard: null }, { write: "US", heard: null }, { write: "API", heard: null }]
  expect(dictionaryReplacer(entries)("Send it to us, the api is ready.")).toBe("Send it to us, the API is ready.")
})
