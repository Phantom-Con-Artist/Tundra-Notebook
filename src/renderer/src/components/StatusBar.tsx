import { available, command, HINTS, keysLabel } from '@renderer/lib/commands'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useActiveSession, useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore, type SidePanel } from '@renderer/stores/ui-store'
import { Ring } from './Ring'
import { Meters } from './Runtime'

const DOCKS: Array<[SidePanel, string]> = [['outline', 'Outline'], ['variables', 'Variables'], ['packages', 'Packages'], ['flow', 'Flow'], ['sequence', 'Sequence'], ['history', 'History'], ['git', 'Git']]

function Hints({ which }: { which: keyof typeof HINTS }) {
  // The editor must keep its cursor when a hint is clicked
  return (
    <div className="hints" onMouseDown={(e) => e.preventDefault()}>
      {HINTS[which].map((id) => {
        const c = command(id)
        return (
          <button key={id} type="button" className="hint" tabIndex={-1} title={c.title} onClick={() => available(c) && c.run()}>
            <kbd>{keysLabel(c.keys!)}</kbd> {c.short ?? (id === 'shortcuts' ? 'all keys' : c.title)}
          </button>
        )
      })}
    </div>
  )
}

function System() {
  const uv = useNotebookStore((s) => s.uv)
  const clis = useNotebookStore((s) => s.clis)
  return (
    <span className="status-system">
      <span data-error={uv.stage === 'error' || undefined}>
        <Ring state={uv.ready ? 'fresh' : uv.stage === 'error' ? 'error' : 'running'} />
        {uv.ready ? 'Python is ready' : uv.message}
      </span>
      {clis && <span>{clis.length === 0 ? 'No agents found' : clis.length === 1 ? '1 agent found' : `${clis.length} agents found`}</span>}
    </span>
  )
}

export function StatusBar({ home }: { home: boolean }) {
  const mode = useUiStore((s) => s.mode)
  const vaultEmpty = useUiStore((s) => s.vaultEmpty)
  const side = useUiStore((s) => s.side)
  const agentsOpen = useUiStore((s) => s.agentsOpen)
  const session = useActiveSession()
  const telemetry = useNotebookStore((s) => (session ? s.telemetry[session.sessionId] : undefined))
  const uv = useNotebookStore((s) => s.uv)
  const saved = useNotebookStore(({ doc }) => (doc?.dirty ? (doc.filePath ? 'Saving soon' : 'Not saved') : doc?.filePath ? 'Saved' : 'New'))
  const path = useNotebookStore((s) => s.doc?.filePath ?? undefined)
  const checks = useDisciplineStore((s) => s.snapshot?.checksAvailable ?? true)
  const history = useDisciplineStore((s) => s.snapshot?.historyAvailable ?? true)
  const alive = session && !['dead', 'disconnected', 'starting'].includes(session.kernelStatus)
  if (home) {
    return (
      <footer className="status">
        <span className="status-mode" role="status">Vault</span>
        <Hints which={vaultEmpty ? 'empty' : 'vault'} />
        <System />
      </footer>
    )
  }
  return (
    <footer className="status">
      <div className="status-docks">
        {DOCKS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={side === id} onClick={() => useUiStore.getState().toggleSide(id)}>{label}</button>
        ))}
      </div>
      <span className="status-mode" role="status">{mode === 'edit' ? 'Edit' : 'Command'}</span>
      <Hints which={mode} />
      {!uv.ready && <span data-error={uv.stage === 'error' || undefined}>{uv.message}</span>}
      {!checks && <span title="Code checks are unavailable, so any edit counts as a change.">Checks off</span>}
      {!history && <span title="Run history cannot be saved right now. Cells still run.">History off</span>}
      {alive && session && telemetry?.kernelPid && <Meters sessionId={session.sessionId} />}
      <span className="status-facts" title={path}>{saved}</span>
      <button type="button" className="status-agents" aria-pressed={agentsOpen} title="Agents (Ctrl+`)" onClick={() => useUiStore.setState({ agentsOpen: !agentsOpen })}>
        Agents
      </button>
    </footer>
  )
}
