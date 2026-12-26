import type { IpcMain, IpcMainInvokeEvent } from "electron"
import type { Requests } from "@shared/types"
import { requestArguments } from "./schemas"

type Sender = "window" | "pill" | null

/** Answers what the windows ask. Only the main window may ask for everything, and only with arguments that make sense. */
export function answer(requests: Requests, ipc: Pick<IpcMain, "handle">, senderOf: (event: IpcMainInvokeEvent) => Sender) {
  for (const name of Object.keys(requests) as (keyof Requests)[]) {
    ipc.handle(name, (event, ...args) => {
      const sender = senderOf(event)
      if (sender !== "window" && !(sender === "pill" && name === "getSettings")) throw new Error("Not allowed")
      return (requests[name] as (...args: unknown[]) => unknown)(...requestArguments[name].parse(args))
    })
  }
}
