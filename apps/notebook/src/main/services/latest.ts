/**
 * Calls through at once when quiet and then at most every `ms`, always ending
 * with the latest. For state that replaces itself, where only the last value matters.
 */
export function latest(ms: number, send: () => void): { poke: () => void; flush: () => void; dispose: () => void } {
  let timer: NodeJS.Timeout | null = null
  let at = -Infinity
  const flush = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    at = performance.now()
    send()
  }
  return {
    poke: () => {
      if (timer) return
      const wait = ms - (performance.now() - at)
      if (wait <= 0) flush()
      else timer = setTimeout(flush, wait)
    },
    flush,
    dispose: () => {
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
}
