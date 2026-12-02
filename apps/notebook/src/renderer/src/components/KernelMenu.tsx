import * as Menu from '@radix-ui/react-dropdown-menu'
import type { CellState } from '@shared/discipline'
import type { KernelStatus } from '@shared/types'
import * as act from '@renderer/lib/actions'
import { memory } from '@renderer/lib/format'
import { useActiveSession, useNotebookStore } from '@renderer/stores/notebook-store'
import { backToNotebook, CommandItem, Item, Line, RadioItem } from './Menus'
import { Ring } from './Ring'

const KERNEL: Record<KernelStatus, { word: string; ring: CellState }> = {
  disconnected: { word: 'No kernel', ring: 'not_run' },
  starting: { word: 'Starting', ring: 'running' },
  idle: { word: 'Ready', ring: 'fresh' },
  busy: { word: 'Running', ring: 'running' },
  restarting: { word: 'Restarting', ring: 'running' },
  interrupting: { word: 'Stopping', ring: 'running' },
  dead: { word: 'Stopped', ring: 'error' },
  error: { word: 'Failed to start', ring: 'error' }
}

export function KernelMenu() {
  const session = useActiveSession()
  const envs = useNotebookStore((s) => s.envs)
  const uv = useNotebookStore((s) => s.uv)
  const doc = useNotebookStore((s) => s.doc?.filePath)
  const telemetry = useNotebookStore((s) => (session ? s.telemetry[session.sessionId] : undefined))
  const env = envs.find((e) => e.pythonPath === session?.pythonPath)
  const setup = !uv.ready && uv.stage !== 'error'
  const look = setup ? { word: 'Setting up Python', ring: 'running' as const } : KERNEL[session?.kernelStatus ?? 'disconnected']
  const path = session?.pythonPath
  const alive = !session?.remote && telemetry?.kernelPid && !['dead', 'disconnected'].includes(session?.kernelStatus ?? '')
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className="kernel" title={setup ? uv.message : 'Kernel and Python'}>
        <Ring state={look.ring} />
        <span>{look.word}</span>
        {session?.remote ? <span className="kernel-env">{session.remote}</span> : env?.version && <span className="kernel-env">Python {env.version}</span>}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu kernel-menu" align="end" sideOffset={4} loop onCloseAutoFocus={backToNotebook}>
          {alive && telemetry && (
            <p className="menu-fact">
              {memory(telemetry.ramMb)}, CPU {Math.round(telemetry.cpuPercent)}%
              {telemetry.gpuName && `, GPU ${Math.round(telemetry.gpuUtilPercent ?? 0)}%`}
            </p>
          )}
          {session?.remote && <p className="menu-fact">Runs on {session.remote}. Variables are lost when the session there ends. {session.joined ? 'The kernel is shared with your notebook there: restarting clears its variables too, and closing this notebook leaves it running.' : 'Closing this notebook stops its kernel, not your session there.'}</p>}
          {path && !session?.remote && <p className="menu-fact mono">{path}</p>}
          {path && !session?.remote && <Item onSelect={() => void act.copyText(path, 'Python path')}>Copy Python path</Item>}
          {doc && <Item onSelect={() => void act.copyText(doc, 'Notebook path')}>Copy notebook path</Item>}
          <Line />
          <Menu.Label className="menu-group">Python for this notebook</Menu.Label>
          <Menu.RadioGroup value={session?.remote ? '' : (path ?? '')} onValueChange={(v) => void act.switchEnvironment(v)}>
            {envs.map((e) => (
              <RadioItem key={e.pythonPath} value={e.pythonPath}>
                {e.name} <span className="meta">{e.version}</span>
              </RadioItem>
            ))}
          </Menu.RadioGroup>
          <CommandItem id="newEnv" />
          <CommandItem id="connectServer" />
          <Line />
          {['interrupt', 'restart', 'restartAll', 'forceStop'].map((id) => <CommandItem key={id} id={id} />)}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
