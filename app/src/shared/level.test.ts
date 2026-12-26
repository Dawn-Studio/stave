import { expect, it } from "vitest"
import { barHeight } from "./level"

it("moves with a normal voice on a laptop microphone and rests in a quiet room", () => {
  expect(barHeight(0)).toBe(0)
  expect(barHeight(0.0009)).toBe(0)
  expect(barHeight(0.0035)).toBeGreaterThan(0.25)
  expect(barHeight(0.007)).toBeGreaterThan(0.45)
  expect(barHeight(0.014)).toBeGreaterThan(0.7)
  expect(barHeight(0.5)).toBe(1)
})
