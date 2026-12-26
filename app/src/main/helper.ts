import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { EventEmitter } from "node:events"
import { createInterface } from "node:readline"
import { log, reason } from "./log"
import { helperEvent, type HelperCommand, type HelperEvent } from "./protocol"

/** Runs the Swift helper and starts it again if it stops. */
export class Helper extends EventEmitter<{ event: [HelperEvent]; exit: [] }> {
  private child: ChildProcessWithoutNullStreams | null = null
  private stopped = false
  private delay = 500
  private restartTimer: NodeJS.Timeout | undefined

  constructor(private readonly path: string) { super() }

  start() {
    const child = spawn(this.path, [], { stdio: "pipe" })
    this.child = child
    const startedAt = Date.now()
    createInterface({ input: child.stdout }).on("line", (line) => { if (child === this.child) this.receive(line) })
    child.stderr.on("data", (data: Buffer) => log(`helper: ${data.toString().trimEnd()}`))
    child.stdin.on("error", () => {}) // The exit handler deals with a helper that has gone away.
    child.on("error", (error) => log(`helper: ${error.message}`))
    child.on("close", (code, signal) => {
      log(`helper stopped (${signal ?? code})`)
      if (child !== this.child) return
      this.child = null
      this.emit("exit")
      if (this.stopped) return
      this.delay = Date.now() - startedAt > 30_000 ? 500 : Math.min(this.delay * 2, 30_000)
      this.restartTimer = setTimeout(() => this.start(), this.delay)
    })
  }

  /** Errors never quote the message: it can hold dictated words. */
  private receive(line: string) {
    let event: HelperEvent
    try { event = helperEvent.parse(JSON.parse(line)) } catch { return log("helper sent a message that is not understood") }
    try { this.emit("event", event) } catch (error) { log(`handling "${event.event}" failed: ${reason(error)}`) }
  }

  /** False when there is no helper to receive it. */
  send(command: HelperCommand): boolean {
    if (!this.child?.stdin.writable) return false
    this.child.stdin.write(`${JSON.stringify(command)}\n`)
    return true
  }

  /** Closing stdin lets the helper finish writing the current recording before it exits. */
  restart() {
    this.delay = 250
    this.child?.stdin.end()
  }

  stop() {
    this.stopped = true
    this.removeAllListeners() // The database is closing too.
    clearTimeout(this.restartTimer)
    this.child?.stdin.end()
  }
}
