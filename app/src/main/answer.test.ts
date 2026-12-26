import { expect, it, vi } from "vitest"
import type { Requests } from "@shared/types"
import { answer } from "./answer"

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const removeDictation = vi.fn()
answer({ getSettings: () => "settings", removeDictation } as unknown as Requests, { handle: (name, handler) => { handlers.set(name, handler as never) } }, (event) => event as never)
const ask = (sender: string | null, name: string, ...args: unknown[]) => handlers.get(name)!(sender, ...args)
const id = "0E8B6A54-0000-4000-8000-000000000000"

it("answers the main window", () => {
  expect(ask("window", "getSettings")).toBe("settings")
  ask("window", "removeDictation", id)
  expect(removeDictation).toHaveBeenCalledWith(id)
})

it("lets the pill read the settings and nothing else", () => {
  expect(ask("pill", "getSettings")).toBe("settings")
  expect(() => ask("pill", "removeDictation", id)).toThrow("Not allowed")
  expect(() => ask(null, "getSettings")).toThrow("Not allowed")
})

it("refuses arguments that make no sense", () => {
  removeDictation.mockClear()
  expect(() => ask("window", "removeDictation", "../..")).toThrow()
  expect(removeDictation).not.toHaveBeenCalled()
})
