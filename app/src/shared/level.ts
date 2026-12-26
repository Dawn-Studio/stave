/** Bar height (0 to 1) for a microphone level. Speech is quiet as a raw number (about 0.01), so this follows loudness in decibels. */
export function barHeight(level: number): number {
  if (level <= 0) return 0
  return Math.max(0, Math.min(1, (20 * Math.log10(level) + 58) / 28))
}
