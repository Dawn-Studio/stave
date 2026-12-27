import { readdirSync, readFileSync } from "node:fs"
import { expect, it } from "vitest"
import { contrast, PAIRS, parse } from "./contrast.mjs"

it("measures contrast as WCAG does", () => {
  expect(contrast(parse("#ffffff"), parse("#000000"))).toBeCloseTo(21, 1)
  expect(contrast(parse("#777777"), parse("#ffffff"))).toBeCloseTo(4.48, 2)
  expect(contrast(parse("oklch(0.627955 0.257683 29.2339)"), parse("#ff0000"))).toBeCloseTo(1, 2)
  expect(parse("oklch(0.624 0.0054 -73.71)")[2]).toBeCloseTo((-73.71 * Math.PI) / 180)
  for (const unknown of ["red", "#fff", "oklch(0.5 0.1 20 / 50%)", undefined]) expect(() => parse(unknown)).toThrow("cannot be measured")
})

it("every theme can be read, in light and dark", () => {
  const css = readFileSync(new URL("../src/renderer/src/themes.css", import.meta.url), "utf8")
  const blocks = new Map([...css.matchAll(/^(\[data-theme="[^"]+"\](?:\.dark)?) \{\n(.*?)\n\}/gms)].map(([, name, body]) => [name, Object.fromEntries([...body.matchAll(/--([\w-]+): (.*);/g)].map(([, key, value]) => [key, value]))]))
  expect(blocks.size).toBe(readdirSync(new URL("../themes", import.meta.url)).filter((file) => file.endsWith(".json")).length * 2)
  const faint = []
  for (const [name, own] of blocks) {
    const vars = { ...blocks.get(name.replace(".dark", "")), ...own }
    for (const [text, surfaces, wanted] of PAIRS) for (const surface of surfaces) {
      const measured = contrast(parse(vars[text]), parse(vars[surface]))
      if (measured < wanted - 0.02) faint.push(`${name} ${text} on ${surface}: ${measured.toFixed(2)}`)
    }
  }
  expect(faint).toEqual([])
})
