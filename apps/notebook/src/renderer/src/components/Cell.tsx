import { fromKey, noteKey, noteWord, sayNote } from '@renderer/lib/kernel-notes'
import { sayUpdated, updatedBy } from '@shared/export-marks'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { insertAfter, interrupt, runCell, runCommand } from '@renderer/lib/actions'
import { explain, lookOf, outputNote } from '@renderer/lib/cell-state'
import { say as sayMemory } from '@shared/memory'
import { duration } from '@renderer/lib/format'
import { renderMarkdown } from '@renderer/lib/markdown'
import { agentName } from '@renderer/lib/agents'
import { baseKey, keepChange, undoChange, useAgentStore } from '@renderer/stores/agent-store'
import { whyOld } from '@renderer/lib/sequence'
import { useCellDiscipline, useDisciplineStore } from '@renderer/stores/discipline-store'
import { useActiveSessionId, useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { CodeEditor } from './CodeEditor'
import { Diff } from './Diff'
import { DotsIcon } from './Icons'
import { InputPrompt } from './InputPrompt'
import { Outputs } from './outputs/Outputs'
import { Ring } from './Ring'
import { RunWarning, ranFor, useRunHealth } from './RunHealth'
import { CellSequence } from './Sequence'

export function InsertBar({ after }: { after: string | null }) {
  return (
    <div className="between">
      <button type="button" tabIndex={-1} onClick={() => insertAfter(after)}>Code</button>
      <button type="button" tabIndex={-1} onClick={() => insertAfter(after, 'markdown')}>Text</button>
    </div>
  )
}

function CellNumber({ id }: { id: string }) {
  return useNotebookStore((s) => (s.doc?.cells.findIndex((c) => c.id === id) ?? -1) + 1)
}

/** Light that moves, where an agent is working. The words say who. Any agent, chat or terminal. */
function AgentHalo({ cellId }: { cellId: string }) {
  const activeSession = useActiveSessionId()
  // Only a halo of this notebook: copies share cell ids, and a call may still run in another tab
  const touch = useAgentStore((s) => (s.touching[cellId]?.sessionId === activeSession ? s.touching[cellId] : undefined))
  if (!touch) return null
  return (
    <div className="agent-halo">
      <i aria-hidden="true"><b /></i>
      <i aria-hidden="true"><b /></i>
      <span role="status">{agentName(touch.who)} is working</span>
    </div>
  )
}

export const Cell = memo(function Cell({ cellId }: { cellId: string }) {
  const oldLink = useDisciplineStore((s) => s.old.get(cellId))
  // Another cell changed this output; it holds only while that cell is as it ran
  // Another run changed this output, and that run no longer stands (the same rule exports and agents use)
  const changedBy = useDisciplineStore((s) => updatedBy(s.snapshot, cellId, s.old))
  const changedAt = useNotebookStore((s) => (changedBy ? (s.doc?.cells.findIndex((c) => c.id === changedBy) ?? -1) + 1 : 0))
  const old = oldLink && whyOld(oldLink)
  // A string, so a cell re-renders only when its own notes change
  const notesKey = useDisciplineStore((s) => noteKey(s.snapshot?.kernel?.notes[cellId]))
  const order = useNotebookStore((s) => (notesKey ? s.doc?.cells : undefined))
  const cell = useNotebookStore((s) => s.cellsById.get(cellId))
  const selected = useUiStore((s) => s.selectedId === cellId)
  const editing = useUiStore((s) => s.selectedId === cellId && s.mode === 'edit')
  const editingText = useUiStore((s) => s.editingText.has(cellId))
  const docId = useNotebookStore((s) => s.doc?.id ?? '')
  const showDiffs = useAgentStore((s) => s.showDiffs)
  const baseline = useAgentStore((s) => s.baselines.get(baseKey(docId, cellId)))
  const menuOpen = useUiStore((s) => s.cellMenu?.id === cellId)
  const discipline = useCellDiscipline(cellId)
  const root = useRef<HTMLElement | null>(null)

  const source = cell?.source ?? ''
  const isCode = cell?.cell_type === 'code'
  const run = useRunHealth(cellId, discipline?.state === 'running', cell?.metadata.tundra?.durationMs)
  const html = useMemo(
    () => (cell?.cell_type === 'markdown' ? renderMarkdown(source) : ''),
    [cell?.cell_type, source]
  )

  useEffect(() => {
    if (!selected) return
    root.current?.scrollIntoView({ block: 'nearest' })
    // Never take focus from a panel, dialog or terminal
    const held = document.activeElement
    const free = !held || held === document.body || Boolean(held.closest('.page'))
    if (!editing && free && !held?.closest('.cm-panel')) root.current?.focus({ preventScroll: true })
  }, [selected, editing])

  // Editors are costly, so build each one as it nears the screen, then keep it
  const [near, setNear] = useState(() => useUiStore.getState().capture)
  useEffect(() => {
    if (near || !root.current) return
    const observer = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setNear(true),
      { root: root.current.closest('.page'), rootMargin: '700px 0px' }
    )
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [near])

  if (!cell) return null
  const kernelNotes = fromKey(notesKey)
  const kernelWord = noteWord(kernelNotes)
  const kernelSaid = kernelNotes.slice(0, 3).map((n) => sayNote(n, (id) => (order?.findIndex((c) => c.id === id) ?? -1) + 1 || null))
  // An emptied cell that still shows output keeps its state: that output came from code that is gone
  const state = isCode && (source.trim() || cell.outputs.length > 0) ? discipline : undefined
  // Fresh code with an old input shows what the notebook does: a result that is out of date
  const ring = old && state?.state === 'fresh' ? 'stale' : (state?.state ?? 'not_run')
  const look = state && lookOf(state)
  const running = state?.state === 'running'
  const showEditor = cell.cell_type !== 'markdown' || editingText || !source.trim()
  const changedSaid = changedBy !== null && cell.outputs.length > 0 ? sayUpdated(changedBy, changedAt || null) : null
  const oldOutput = state !== undefined && (!['fresh', 'error'].includes(state.state) || !!old || !!changedSaid)
  const ms = cell.metadata.tundra?.durationMs
  const author = cell.metadata.tundra?.lastEditedBy
  const note = cell.outputs.length > 0 ? outputNote(state) : ''
  const foot = [
    note || (!running && ms !== undefined && (state?.state === 'error' ? `Failed after ${duration(ms)}` : `Ran in ${duration(ms)}`)),
    !running && !note && sayMemory(cell.metadata.tundra?.memory),
    author?.startsWith('mcp:') && 'edited by an agent'
  ].filter(Boolean)

  const body = !showEditor ? (
    <div className="prose" onDoubleClick={() => runCommand('edit')} dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <div className="frame">
      <div className="panel">
        {!near && !editing ? (
          <pre className="editor editor-idle">{source || ' '}</pre>
        ) : (
          <CodeEditor cellId={cellId} type={cell.cell_type} value={source} focused={editing} discipline={state} baseline={showDiffs && typeof baseline === 'string' ? baseline : undefined} />
        )}
      </div>
    </div>
  )

  return (
    <>
      <section
        role="group"
        ref={root}
        id={`cell-${cellId}`}
        className="cell"
        data-type={cell.cell_type}
        data-selected={selected || undefined}
        data-editing={editing || undefined}
        data-agent-new={(showDiffs && baseline === null) || undefined}
        data-state={state?.state}
        data-health={run && run.health.level !== 'ok' ? run.health.level : undefined}
        tabIndex={selected ? 0 : -1}
        aria-label={`${isCode ? 'Code' : 'Text'} cell. ${state ? explain(state) : ''}`}
        onMouseDown={(e) => {
          if (selected && !editing) return
          if (!(e.target as HTMLElement).closest('.cm-editor, button, input, select, a')) {
            useUiStore.getState().select(cellId, 'command')
          }
        }}
      >
        <div className="margin-col" data-state={state?.state}>
          {isCode && (
            <>
              <button
                type="button"
                className="ring-button"
                tabIndex={-1}
                title={`${state ? explain(state) : 'Empty cell.'}\n${running ? 'Click to stop.' : 'Click to run (Ctrl+Enter).'}`}
                aria-label={running ? 'Interrupt' : 'Run cell'}
                onClick={() => (running ? interrupt() : runCell(cellId))}
              >
                <Ring state={ring} />
                <span className="ring-num">{running || state?.state === 'not_run' ? '' : (cell.execution_count ?? '')}</span>
                <svg className="ring-act" viewBox="0 0 12 12" aria-hidden="true">
                  <path d={running ? 'M2 2h8v8H2z' : 'M3 1.2 10.6 6 3 10.8z'} />
                </svg>
              </button>
              {old && <span className="word" style={{ color: 'var(--stale)' }} title={old}>OLD INPUT</span>}
              {!old && changedSaid && <span className="word" style={{ color: 'var(--stale)' }} title={changedSaid}>UPDATED</span>}
              {kernelWord && (!old || kernelWord.level === 'error') && (
                <span className="word" style={{ color: kernelWord.level === 'error' ? 'var(--error)' : 'var(--stale)' }} title={kernelSaid.join('\n')}>{kernelWord.word}</span>
              )}
              {look?.label && (
                <span className="word" style={{ color: run?.health.word ? (run.health.level === 'critical' ? 'var(--error)' : 'var(--stale)') : look.color }}>{run?.health.word || look.label}</span>
              )}
              {run && ranFor(run.ran) && <span className="ran-for">{ranFor(run.ran)}</span>}
            </>
          )}
        </div>

        <div className="body">
          <AgentHalo cellId={cellId} />
          {body}
          {showDiffs && baseline !== undefined && baseline !== source && (
            <div className="review">
              {!showEditor && typeof baseline === 'string' && <Diff before={baseline} after={source} />}
              <span>{baseline === null ? 'Added by an agent' : 'Changed by an agent'}</span>
              <button type="button" className="link" onClick={() => keepChange(cellId)}>Keep</button>
              <button type="button" className="link" onClick={() => void undoChange(cellId)}>Undo</button>
            </div>
          )}
          {run && <RunWarning health={run.health} ran={run.ran} />}
          {isCode && <InputPrompt cellId={cellId} />}
          {isCode && <Outputs cellId={cellId} outputs={cell.outputs} old={oldOutput} />}
          {selected && (
            <p className="foot">
              <span>Cell <CellNumber id={cellId} />{foot.length > 0 && `. ${foot.join(', ')}`}</span>
              {old && <span className="say-stale">{old}</span>}
              {changedSaid && <span className="say-stale">{changedSaid}</span>}
              {kernelSaid.map((t) => <span key={t} className="say-stale">{t}</span>)}
              {isCode && <CellSequence id={cellId} />}
            </p>
          )}
        </div>

        <button
          type="button"
          className="icon cell-more"
          tabIndex={selected ? 0 : -1}
          aria-label="Cell actions"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="Cell actions"
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            useUiStore.getState().select(cellId, 'command')
            useUiStore.setState({ cellMenu: { id: cellId, x: box.right, y: box.bottom } })
          }}
        >
          <DotsIcon />
        </button>
      </section>
      <InsertBar after={cellId} />
    </>
  )
})
