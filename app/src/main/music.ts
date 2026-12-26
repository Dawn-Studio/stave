import { execFile } from "node:child_process"
import { userInfo } from "node:os"
import { promisify } from "node:util"
import { log } from "./log"

const run = promisify(execFile)
const PLAYERS = ["Spotify", "Music"] as const
type Player = (typeof PLAYERS)[number]

export interface Players {
  running(): Promise<Player[]>
  /** True when it was playing and is now paused. */
  pause(player: Player): Promise<boolean>
  play(player: Player): Promise<void>
}

const script = async (source: string) => (await run("osascript", ["-e", source], { timeout: 3000 })).stdout.trim()

/** Only ever talks to a player that is already running: naming a closed app in AppleScript would open it. */
const macPlayers: Players = {
  running: async () => {
    // pgrep exits with 1 when nothing matches.
    const names = await run("pgrep", ["-xl", "-U", String(userInfo().uid), PLAYERS.join("|")], { timeout: 1000 }).then((result) => result.stdout, () => "")
    return PLAYERS.filter((player) => names.split("\n").some((line) => line.endsWith(` ${player}`)))
  },
  pause: async (player) => (await script(`tell application "${player}"\nif player state is playing then\npause\nreturn "paused"\nend if\nend tell`)) === "paused",
  play: async (player) => { await script(`tell application "${player}" to play`) },
}

/** Pauses music while dictating, and starts again only what it paused itself. */
export class Music {
  private paused: Player[] = []
  private wanted = false
  private timer: NodeJS.Timeout | undefined
  private queue: Promise<void> = Promise.resolve()

  /** The delay skips short taps and shortcuts that use the same key. */
  constructor(private readonly players: Players = macPlayers, private readonly delayMs = 300) {}

  pause() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.want(true), this.delayMs)
  }

  resume() {
    clearTimeout(this.timer)
    if (this.wanted) this.want(false)
  }

  settled() { return this.queue }

  private want(paused: boolean) {
    this.wanted = paused
    // One change at a time, so a quick release never overtakes the pause it belongs to.
    this.queue = this.queue.then(() => this.apply()).catch((error: Error) => log(`music: ${error.message}`))
  }

  private async apply() {
    if (this.wanted && !this.paused.length) {
      for (const player of await this.players.running()) {
        if (await this.players.pause(player).catch(() => false)) this.paused.push(player)
      }
    } else if (!this.wanted && this.paused.length) {
      const paused = this.paused
      this.paused = []
      const running = await this.players.running()
      for (const player of paused) if (running.includes(player)) await this.players.play(player).catch(() => {})
    }
  }
}
