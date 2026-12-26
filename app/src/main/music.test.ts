import { expect, it } from "vitest"
import { Music, type Players } from "./music"

function setup(playing: Record<string, boolean>) {
  const log: string[] = []
  const players: Players = {
    running: async () => Object.keys(playing) as never,
    pause: async (player) => { const was = playing[player]!; if (was) { log.push(`pause ${player}`); playing[player] = false } return was },
    play: async (player) => { log.push(`play ${player}`); playing[player] = true },
  }
  return { log, playing, music: new Music(players, 5) }
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

it("resumes only what it paused", async () => {
  const { log, music } = setup({ Spotify: true, Music: false })
  music.pause(); await wait(15); music.resume(); await music.settled()
  expect(log).toEqual(["pause Spotify", "play Spotify"])
})
it("ignores a short tap", async () => {
  const { log, music } = setup({ Spotify: true })
  music.pause(); music.resume(); await wait(15); await music.settled()
  expect(log).toEqual([])
})
it("two dictations in a row end with music playing", async () => {
  const { playing, music } = setup({ Spotify: true })
  music.pause(); await wait(10); music.resume(); music.pause(); await wait(10); music.resume(); await music.settled()
  expect(playing.Spotify).toBe(true)
})
it("does not reopen a player that was closed meanwhile", async () => {
  const { log, playing, music } = setup({ Spotify: true })
  music.pause(); await wait(15); delete playing.Spotify; music.resume(); await music.settled()
  expect(log).toEqual(["pause Spotify"])
})
