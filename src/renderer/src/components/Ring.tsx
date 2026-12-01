import { memo } from 'react'
import type { CellState } from '@shared/discipline'
import type { CoreLayer } from '@shared/vault'

/** Closed when output and code agree; every other state is a different shape. */
export const Ring = memo(function Ring({ state }: { state: CellState }) {
  return (
    <svg className="ring" viewBox="0 0 32 32" data-state={state} aria-hidden="true">
      <circle cx="16" cy="16" r="13" pathLength="100" />
    </svg>
  )
})

type Arc = CellState | Exclude<CoreLayer, 'text'>
const URGENT: Arc[] = ['running', 'queued', 'error', 'stale', 'not_run', 'unrun', 'ran', 'fresh']
const MAX_ARCS = 60

/** Past sixty cells an arc is a speck, so neighbors share one and show the worst of them. */
export function arcs(states: Arc[]): Arc[] {
  if (states.length <= MAX_ARCS) return states
  const out: Arc[] = []
  for (let i = 0; i < MAX_ARCS; i++) {
    const part = states.slice(Math.floor((i * states.length) / MAX_ARCS), Math.floor(((i + 1) * states.length) / MAX_ARCS))
    out.push(URGENT.find((s) => part.includes(s)) ?? part[0])
  }
  return out
}

/** One arc for each code cell, clockwise from the top. */
export const NotebookRing = memo(
  function NotebookRing({ states, className = '' }: { states: Arc[]; className?: string }) {
    const shown = arcs(states)
    const whole = shown.length === 0 ? 'not_run' : shown.every((s) => s === 'fresh') ? 'fresh' : null
    const n = shown.length
    const gap = n === 1 ? 0 : Math.min(3, 36 / n)
    const seg = 100 / n - gap
    return (
      <svg className={`nb-ring ${className}`} viewBox="0 0 32 32" aria-hidden="true">
        {whole ? (
          <circle cx="16" cy="16" r="13" pathLength="100" data-state={whole} />
        ) : (
          shown.map((s, i) => (
            <circle
              key={i}
              cx="16"
              cy="16"
              r="13"
              pathLength="100"
              data-state={s}
              strokeDasharray={`${seg} ${100 - seg}`}
              strokeDashoffset={-((i * 100) / n + gap / 2)}
            />
          ))
        )}
      </svg>
    )
  },
  (a, b) => a.className === b.className && a.states.join() === b.states.join()
)

export const layerArcs = (layers: CoreLayer[]): Array<Exclude<CoreLayer, 'text'>> =>
  layers.filter((l): l is Exclude<CoreLayer, 'text'> => l !== 'text')
