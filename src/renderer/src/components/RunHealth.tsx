import { useEffect, useState } from 'react'
import { interrupt, forceStop } from '@renderer/lib/actions'
import { duration } from '@renderer/lib/format'
import { runHealth, type Health } from '@renderer/lib/run-health'
import { startKey, useDisciplineStore } from '@renderer/stores/discipline-store'
import { useActiveSessionId, useNotebookStore } from '@renderer/stores/notebook-store'
import { useRuntimeStore, type Sample } from '@renderer/stores/runtime-store'
import { useUiStore } from '@renderer/stores/ui-store'

const NONE: Sample[] = []
const STUCK_MS = 8000

/** How a running cell is doing. Asks for nothing while nothing runs. */
export function useRunHealth(cellId: string, running: boolean, lastMs: number | undefined): { health: Health; ran: number } | null {
  const sessionId = useActiveSessionId()
  const startedAt = useDisciplineStore((s) => (running && sessionId ? s.started[startKey(sessionId, cellId)] : undefined))
  const samples = useRuntimeStore((s) => (running && sessionId ? (s.samples[sessionId] ?? NONE) : NONE))
  const waiting = useNotebookStore((s) => Boolean(running && sessionId && s.inputRequests[sessionId]?.cellId === cellId))
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])
  if (!running || startedAt === undefined) return null
  return { health: runHealth({ now, startedAt, lastMs, samples, waitingForInput: waiting }), ran: Math.max(0, now - startedAt) }
}

/** Said in the cell itself, with the way out beside it. */
export function RunWarning({ health, ran }: { health: Health; ran: number }) {
  const [asked, setAsked] = useState<number | null>(null)
  if (health.level === 'ok' || health.word === 'INPUT') return null
  const stuck = asked !== null && ran - asked > STUCK_MS
  return (
    <div className="run-warning" data-level={health.level} role={health.level === 'critical' ? 'alert' : 'status'}>
      <span><b>{health.level === 'critical' ? 'Critical' : 'Heads up'}</b> {health.text}</span>
      <span className="run-warning-acts">
        <button type="button" className="link" disabled={asked !== null && !stuck} onClick={() => { setAsked(ran); interrupt() }}>{asked === null ? 'Stop this cell' : stuck ? 'Try again' : 'Stopping'}</button>
        {stuck && <button type="button" className="link" onClick={() => void forceStop()}>Force stop</button>}
        <button type="button" className="link" onClick={() => useUiStore.setState({ side: 'runtime', lastSide: 'runtime' })}>Runtime</button>
      </span>
    </div>
  )
}

export const ranFor = (ms: number): string => (ms < 2000 ? '' : duration(Math.floor(ms / 1000) * 1000))
