import { useState, type ReactNode } from 'react'
import type { ErrorOutput } from '@shared/types'
import { copyText, showLine } from '@renderer/lib/actions'
import { failedLine, message, plain } from '@renderer/lib/failure'

/** What broke and where, first. The traceback is one click away. */
export function Failure({ cellId, output, trace }: { cellId: string; output: ErrorOutput; trace: ReactNode }) {
  const [open, setOpen] = useState(false)
  const line = failedLine(output)
  const text = output.traceback?.length ? plain(output.traceback.join('\n')) : `${output.ename}: ${output.evalue}`
  return (
    <div className="failure">
      <p className="failure-head"><b>{output.ename}</b> {message(output)}</p>
      <p className="failure-acts">
        {line !== null && <button type="button" className="link" onClick={() => showLine(cellId, line)}>Go to line {line}</button>}
        <button type="button" className="link" onClick={() => void copyText(text, 'Error')}>Copy</button>
        {trace && (
          <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide traceback' : 'Traceback'}
          </button>
        )}
      </p>
      {open && <div className="trace">{trace}</div>}
    </div>
  )
}
