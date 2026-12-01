import { useMemo } from 'react'
import { lineDiff, type DiffLine } from '@shared/history'

const CONTEXT = 2
const SIGN = { same: ' ', add: '+', del: '−' }
const WORD = { same: '', add: 'added: ', del: 'removed: ' }

/** Lines that changed, with a little around them. The sign says which; color only helps. */
export function Diff({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => {
    const lines = lineDiff(before, after)
    const near = lines.map((_, i) => lines.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((l) => l.kind !== 'same'))
    const out: Array<DiffLine | null> = []
    lines.forEach((l, i) => {
      if (near[i]) out.push(l)
      else if (out.at(-1) !== null) out.push(null)
    })
    return out
  }, [before, after])
  if (rows.every((r) => r === null)) return <p className="meta">The same as now.</p>
  return (
    <pre className="diff" tabIndex={0} aria-label="Differences">
      {rows.map((r, i) =>
        r === null ? (
          <span key={i} className="diff-gap">⋯</span>
        ) : (
          <span key={i} className="diff-line" data-kind={r.kind}>
            <i aria-hidden="true">{SIGN[r.kind]}</i>
            <span className="sr">{WORD[r.kind]}</span>
            {r.text || ' '}
          </span>
        )
      )}
    </pre>
  )
}
