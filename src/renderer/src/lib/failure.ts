import type { ErrorOutput } from '@shared/types'

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g

export function plain(text: string): string {
  return text.replace(ANSI, '')
}

/**
 * The line of this cell that failed. Jupyter lists the cell's own frame first,
 * before any function it called.
 */
export function failedLine(output: ErrorOutput): number | null {
  const text = plain((output.traceback ?? []).join('\n'))
  const m = /(?:Cell In\s?\[\d+\]|Input In \[\d+\]), line (\d+)/.exec(text) ?? /^\s*-+> (\d+)\b/m.exec(text)
  return m ? Number(m[1]) : null
}

/** The first line of the message; the rest is in the traceback. */
export function message(output: ErrorOutput): string {
  const first = plain(output.evalue ?? '').trim().split('\n')[0]
  return first.length > 300 ? `${first.slice(0, 300)}…` : first
}
