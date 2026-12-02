import { Fragment, useMemo, type ReactNode } from 'react'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore, type SidePanel as Panel } from '@renderer/stores/ui-store'
import { FlowPanel } from './Flow'
import { GitPanel } from './GitPanel'
import { HistoryPanel } from './HistoryPanel'
import { CrossIcon } from './Icons'
import { Packages } from './Packages'
import { ResizeHandle } from './ResizeHandle'
import { RuntimePanel } from './Runtime'
import { Variables } from './Variables'
import { SequencePanel } from './Sequence'

const LABEL: Record<Panel, string> = { outline: 'Outline', variables: 'Variables', packages: 'Packages', flow: 'Flow', sequence: 'Sequence', history: 'History', git: 'Git', runtime: 'Runtime' }

function Outline() {
  const cells = useNotebookStore((s) => s.doc?.cells)
  const headings = useMemo(
    () =>
      (cells ?? [])
        .filter((c) => c.cell_type === 'markdown')
        .flatMap((c) =>
          [...c.source.replace(/```[\s\S]*?```/g, '').matchAll(/^(#{1,4})\s+(.+)$/gm)].map((m) => ({
            id: c.id,
            level: m[1].length,
            text: m[2].replace(/[*_`]/g, '')
          }))
        ),
    [cells]
  )
  if (!headings.length) return <p className="meta">Headings in text cells appear here.</p>
  return (
    <ul className="outline">
      {headings.map((h, i) => (
        <li key={`${h.id}-${i}`}>
          <button type="button" style={{ paddingLeft: `${(h.level - 1) * 16 + 10}px` }} onClick={() => useUiStore.getState().select(h.id)}>
            {h.text}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Starts over for another notebook, so nothing of one is ever shown for the other. */
function ForNotebook({ children }: { children: ReactNode }) {
  const key = useNotebookStore((s) => `${s.doc?.id} ${s.doc?.filePath}`)
  return <Fragment key={key}>{children}</Fragment>
}

const PANEL: Record<Panel, ReactNode> = {
  outline: <Outline />,
  variables: <ForNotebook><Variables /></ForNotebook>,
  packages: <Packages />,
  flow: <ForNotebook><FlowPanel /></ForNotebook>,
  sequence: <SequencePanel />,
  history: <ForNotebook><HistoryPanel /></ForNotebook>,
  git: <ForNotebook><GitPanel /></ForNotebook>,
  runtime: <RuntimePanel />
}

export function LeftDock() {
  const side = useUiStore((s) => s.side)
  if (!side) return null
  return (
    <aside className="dock dock-left" data-panel={side} aria-label={LABEL[side]}>
      <ResizeHandle name="left" label={`${LABEL[side]} panel`} edge="right" />
      <div className="dock-head">
        <h2>{LABEL[side]}</h2>
        <button type="button" className="icon" aria-label="Close" title="Close (Ctrl+B)" onClick={() => useUiStore.getState().toggleSide(side)}>
          <CrossIcon />
        </button>
      </div>
      <div className="dock-body">
        {PANEL[side]}
      </div>
    </aside>
  )
}
