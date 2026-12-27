// Colours of a theme that are too faint to read get darker or lighter, and keep their hue.

const linear = (value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4

/** #rrggbb or oklch(...) as [lightness, chroma, hue in radians]. */
export function parse(color) {
  const parts = /^oklch\(([\d.]+)(%?) ([\d.]+) (-?[\d.]+)\)$/.exec(color)
  if (parts) return [Number(parts[1]) / (parts[2] ? 100 : 1), Number(parts[3]), (Number(parts[4]) * Math.PI) / 180]
  if (!/^#[\da-f]{6}$/i.test(color)) throw new Error(`This colour cannot be measured: ${color}`)
  const [r, g, b] = [1, 3, 5].map((at) => linear(parseInt(color.slice(at, at + 2), 16) / 255))
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const c = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, c), Math.atan2(c, a)]
}

function luminance([lightness, chroma, hue]) {
  const a = chroma * Math.cos(hue), b = chroma * Math.sin(hue)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  const [red, green, blue] = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((value) => Math.min(1, Math.max(0, value)))
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/** As WCAG 2.2 measures it. */
export function contrast(one, other) {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a)
  return (high + 0.05) / (low + 0.05)
}

// What is written or drawn on what in the app, and the contrast WCAG 2.2 AA asks for.
export const PAIRS = [
  ["foreground", ["background", "secondary"], 4.5],
  ["muted-foreground", ["background", "secondary", "accent"], 4.5],
  ["secondary-foreground", ["secondary", "background"], 4.5],
  ["accent-foreground", ["accent"], 4.5],
  ["popover-foreground", ["popover"], 4.5],
  ["primary-foreground", ["primary"], 4.5],
  ["destructive-foreground", ["destructive"], 4.5],
  ["sidebar-foreground", ["sidebar"], 4.5],
  ["sidebar-accent-foreground", ["sidebar-accent", "sidebar"], 4.5],
  ["input", ["background", "secondary"], 3],
  ["ring", ["background", "secondary", "sidebar"], 3],
]

/** The colours that have to change, as { name: value }. */
export function corrections(vars) {
  const changed = {}
  const color = (name) => parse(changed[name] ?? vars[name])
  for (const [name, surfaces, wanted] of PAIRS) {
    if (surfaces.every((surface) => contrast(color(name), color(surface)) >= wanted)) continue
    const step = luminance(color(name)) > luminance(color(surfaces[0])) ? 0.004 : -0.004
    const [text, enough] = move(color(name), step, (text) => surfaces.every((surface) => contrast(text, color(surface)) > wanted))
    changed[name] = write(text)
    if (enough) continue
    // White on orange, for example: the text cannot get lighter, so the surface gets darker.
    if (surfaces.length > 1) throw new Error(`${name} cannot be read on all of ${surfaces.join(", ")}`)
    changed[surfaces[0]] = write(move(color(surfaces[0]), -step, (surface) => contrast(text, surface) > wanted)[0])
  }
  return changed
}

/** Changes the lightness until it is enough, or until there is nothing left to change. */
function move([start, chroma, hue], step, enough) {
  let lightness = start
  while (!enough([lightness, chroma, hue])) {
    if (lightness <= 0 || lightness >= 1) return [[lightness, chroma, hue], false]
    lightness = Math.min(1, Math.max(0, lightness + step))
  }
  return [[lightness, chroma, hue], true]
}

const write = ([lightness, chroma, hue]) => `oklch(${lightness.toFixed(3)} ${chroma.toFixed(4)} ${((hue * 180) / Math.PI).toFixed(2)})`
