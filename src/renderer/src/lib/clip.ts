const MAX_LINES = 400
const MAX_CHARS = 100_000

export interface Clipped {
  text: string
  /** Lines hidden, or characters when a single line is too long. */
  hidden: number
}

/** Keep the start and the end: errors and progress usually live at the ends. */
export function clip(text: string): Clipped {
  let out = text
  let hidden = 0
  const lines = out.split('\n')
  if (lines.length > MAX_LINES) {
    const half = MAX_LINES / 2
    hidden = lines.length - MAX_LINES
    out = [...lines.slice(0, half), `⋯ ${hidden.toLocaleString()} lines hidden ⋯`, ...lines.slice(-half)].join('\n')
  }
  if (out.length > MAX_CHARS) {
    const cut = out.length - MAX_CHARS
    hidden ||= cut
    out = `${out.slice(0, MAX_CHARS / 2)}\n⋯ ${cut.toLocaleString()} characters hidden ⋯\n${out.slice(-MAX_CHARS / 2)}`
  }
  return { text: out, hidden }
}
