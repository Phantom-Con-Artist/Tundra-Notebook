import { useEffect, useMemo, useRef } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as act from '@renderer/lib/actions'
import { codeStates, lookOf, truthParts } from '@renderer/lib/cell-state'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { NotebookRing, Ring } from './Ring'
import { useOldInputs } from './Sequence'
import { freshWord } from '@shared/export-marks'
import type { DisciplineSnapshot } from '@shared/discipline'

const NONE: never[] = []

/** Cells current by their own code and inputs, but with a word the screen shows: UNDEFINED, OLD VALUE, GHOST, UPDATED. */
function needWords(shows: ReadonlySet<string>, code: Array<{ id: string; state: string }>, old: Map<string, unknown>, snapshot: DisciplineSnapshot | null): Map<string, { word: string; level: string }> {
  const out = new Map<string, { word: string; level: string }>()
  for (const c of code) {
    if (c.state !== 'fresh' || old.has(c.id)) continue
    const w = freshWord(snapshot, c.id, old, shows.has(c.id))
    if (w) out.set(c.id, w)
  }
  return out
}

/** Which cells show output, as one string, so a new print in a cell that already shows something changes nothing here. */
function useShows(): ReadonlySet<string> {
  const key = useNotebookStore((s) => (s.doc?.cells ?? NONE).filter((c) => c.outputs.length).map((c) => c.id).join(' '))
  return useMemo(() => new Set(key ? key.split(' ') : []), [key])
}

export function useCodeStates() {
  const cells = useNotebookStore((s) => s.doc?.cells ?? NONE)
  const snapshot = useDisciplineStore((s) => s.snapshot)
  return useMemo(() => codeStates(cells, snapshot), [cells, snapshot])
}

/** Is what I see still true? The whole notebook, in one ring and a few words. */
export function Truth() {
  const open = useUiStore((s) => s.truthOpen)
  const code = useCodeStates()
  const old = useOldInputs()
  const snapshot = useDisciplineStore((s) => s.snapshot)
  const shows = useShows()
  const words = useMemo(() => needWords(shows, code, old, snapshot), [shows, code, old, snapshot])
  const states = code.map((c) => c.state)
  const parts = truthParts(states)
  if (old.size) parts.push({ text: `${old.size} with old input`, tone: 'stale' })
  // Never "All current" while the kernel says a cell would not work, or holds what nothing makes
  const byWord = new Map<string, { n: number; error: boolean }>()
  for (const w of words.values()) {
    const was = byWord.get(w.word) ?? { n: 0, error: false }
    byWord.set(w.word, { n: was.n + 1, error: was.error || w.level === 'error' })
  }
  for (const [word, { n, error }] of byWord) parts.push({ text: `${n} ${word.toLowerCase()}`, tone: error ? 'error' : 'stale' })
  // The ring follows the cells' own rings; a word from the kernel is said, not drawn
  const shown = code.map((c) => (old.has(c.id) ? ('stale' as const) : c.state))
  const trigger = useRef<HTMLButtonElement | null>(null)
  const set = (truthOpen: boolean): void => useUiStore.setState({ truthOpen })
  useEffect(() => () => useUiStore.setState({ truthOpen: false }), [])
  return (
    <Dialog.Root open={open} onOpenChange={set} modal={false}>
      <div className="truth-at">
        <Dialog.Trigger ref={trigger} className="truth" title="What needs you in this notebook">
          <NotebookRing states={shown} />
          <span role="status">
            {parts.length ? (
              parts.map((p, i) => (
                <span key={p.text}>
                  {i > 0 && ', '}
                  <span className={`say-${p.tone}`}>{p.text}</span>
                </span>
              ))
            ) : (
              <span className={states.length ? 'say-fresh' : undefined}>{states.length ? 'All current' : 'No code yet'}</span>
            )}
          </span>
        </Dialog.Trigger>
        <Dialog.Content
          className="sheet-pop truth-pop"
          aria-describedby={undefined}
          onInteractOutside={(e) => trigger.current?.contains(e.target as Node) && e.preventDefault()}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            act.focusNotebook()
          }}
        >
          <TruthList code={code} close={() => set(false)} />
        </Dialog.Content>
      </div>
    </Dialog.Root>
  )
}

function TruthList({ code, close }: { code: ReturnType<typeof useCodeStates>; close: () => void }) {
  const name = useNotebookStore((s) => s.doc?.name.replace(/\.ipynb$/, '') ?? '')
  const cells = useNotebookStore((s) => s.cellsById)
  const snapshot = useDisciplineStore((s) => s.snapshot)
  const old = useOldInputs()
  const shows = useShows()
  const words = useMemo(() => needWords(shows, code, old, snapshot), [shows, code, old, snapshot])
  const needs = code.filter((c) => c.state !== 'fresh' || old.has(c.id) || words.has(c.id))
  const stale = code.filter((c) => c.state === 'stale').length + old.size
  const unrun = code.some((c) => c.state === 'not_run')
  return (
    <>
      <div className="truth-head">
        <NotebookRing states={code.map((c) => (old.has(c.id) ? 'stale' : c.state))} />
        <div>
          <Dialog.Title className="truth-name">{name}</Dialog.Title>
          <p className="meta">
            {code.length === 0
              ? 'There is no code to check.'
              : `${code.length - needs.length} of ${code.length} code ${code.length === 1 ? 'cell is' : 'cells are'} current.`}
          </p>
        </div>
      </div>
      {needs.length > 0 && (
        <ul className="truth-list">
          {needs.map(({ id, state }) => {
            const look = lookOf(snapshot?.states[id] ?? { cellId: id, state, sourceKey: '', marks: [] })
            const line = cells.get(id)?.source.trim().split('\n')[0] ?? ''
            return (
              <li key={id}>
                <button type="button" onClick={() => { close(); useUiStore.getState().select(id) }}>
                  <Ring state={old.has(id) ? 'stale' : state} />
                  <code>{line}</code>
                  <span className="word" style={{ color: old.has(id) ? 'var(--stale)' : words.has(id) ? (words.get(id)!.level === 'error' ? 'var(--error)' : 'var(--stale)') : look.color }}>
                    {old.has(id) ? 'OLD INPUT' : (words.get(id)?.word ?? look.label)}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {snapshot && !snapshot.checksAvailable && (
        <p className="meta">Code checks are off, so any edit counts as a change.</p>
      )}
      {snapshot && !snapshot.historyAvailable && (
        <p className="meta">Run history cannot be saved right now. Cells still run.</p>
      )}
      <div className="truth-acts">
        {stale > 0 ? (
          <button type="button" className="button primary" onClick={() => { close(); act.runStale() }}>Run {stale} stale</button>
        ) : (
          unrun && <button type="button" className="button primary" onClick={() => { close(); act.runAll() }}>Run all</button>
        )}
        {needs.some((c) => c.state === 'error' || c.state === 'stale' || old.has(c.id)) && (
          <button type="button" className="button" onClick={() => { close(); act.nextProblem() }}>Next problem</button>
        )}
      </div>
    </>
  )
}
