import { useEffect, useRef } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useShallow } from 'zustand/react/shallow'
import type { CellState } from '@shared/discipline'
import * as act from '@renderer/lib/actions'
import { command, keysLabel } from '@renderer/lib/commands'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { isPlaceholder, useActiveSession, useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { Chevron, CrossIcon, PlusIcon } from './Icons'
import { backToNotebook, CommandItem, Line } from './Menus'
import { Ring } from './Ring'
import { useOldInputs } from './Sequence'
import { Truth, useCodeStates } from './Truth'

const TAB_WORD: Record<CellState, string> = {
  fresh: 'all current',
  stale: 'has stale cells',
  error: 'has an error',
  running: 'running',
  queued: 'running',
  not_run: 'has cells not run'
}

function Tabs({ home }: { home: boolean }) {
  const sessions = useNotebookStore(useShallow((s) => s.sessions.filter((x) => !isPlaceholder(x))))
  const states = useDisciplineStore((s) => s.tabs)
  const strip = useRef<HTMLElement | null>(null)
  const active = sessions.find((s) => s.isActive)?.sessionId
  useEffect(() => {
    strip.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, home])
  return (
    <nav ref={strip} className="tabs" aria-label="Open notebooks">
      <div className="tab" data-active={home || undefined}>
        <button type="button" className="tab-name" aria-current={home ? 'page' : undefined} onClick={act.goHome}>Vault</button>
      </div>
      {sessions.map((s) => {
        const on = !home && s.isActive
        const state = states[s.sessionId] ?? 'not_run'
        const name = s.name.replace(/\.ipynb$/, '')
        return (
          <div
            key={s.sessionId}
            className="tab"
            data-active={on || undefined}
            onAuxClick={(e) => e.button === 1 && void act.closeTab(s.sessionId)}
          >
            <button
              type="button"
              className="tab-name"
              aria-current={on ? 'page' : undefined}
              title={`${s.filePath ?? 'Not saved yet'}\n${name} ${TAB_WORD[state]}`}
              onClick={() => act.switchTab(s.sessionId)}
              onDoubleClick={() => void act.renameTab(s.sessionId)}
            >
              <Ring state={state} />
              <span className="tab-text">{name}</span>
              <span className="sr">, {TAB_WORD[state]}</span>
              {s.dirty && <span className="unsaved" role="img" aria-label="unsaved changes" />}
            </button>
            <button type="button" className="tab-close" aria-label={`Close ${name}`} onClick={() => void act.closeTab(s.sessionId)}>
              <CrossIcon />
            </button>
          </div>
        )
      })}
      <button type="button" className="icon tab-new" aria-label="New notebook" title="New notebook (Ctrl+N)" onClick={() => void act.newNotebook()}>
        <PlusIcon />
      </button>
    </nav>
  )
}

function Actions() {
  const code = useCodeStates()
  const old = useOldInputs()
  const stale = code.filter((c) => c.state === 'stale').length + old.size
  const canRun = useUiStore((s) => s.selectedId !== null)
  const status = useActiveSession()?.kernelStatus
  const running = status === 'busy' || status === 'interrupting' || code.some((c) => c.state === 'running' || c.state === 'queued')
  const run = command('runAdvance')
  const stop = command('interrupt')
  const restart = command('restart')
  return (
    <div className="actions">
      <Truth />
      {stale > 0 && (
        <button type="button" className="button framed" title={`Run stale cells (${keysLabel('Mod+Shift+Enter')})`} onClick={() => { act.runStale(); act.focusNotebook() }}>
          Run {stale} stale
        </button>
      )}
      <span className="split">
        <button type="button" className="button primary" disabled={!canRun} title="Run and advance (Shift+Enter)" onClick={() => { run.run(); act.focusNotebook() }}>
          Run
        </button>
        <Menu.Root modal={false}>
          <Menu.Trigger className="button primary" aria-label="More ways to run" disabled={!canRun}><Chevron /></Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="menu" align="end" sideOffset={6} loop onCloseAutoFocus={backToNotebook}>
              {['runAdvance', 'runStay', 'runInsert'].map((id) => <CommandItem key={id} id={id} />)}
              <Line />
              {['runAll', 'runAbove', 'runBelow', 'runNeeded', 'runRipple', 'runStale'].map((id) => <CommandItem key={id} id={id} />)}
              <Line />
              <CommandItem id="restartAll" />
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </span>
      <button type="button" className="button" disabled={!running} title="Interrupt (I I)" onClick={() => { stop.run(); act.focusNotebook() }}>Stop</button>
      <button type="button" className="button" title="Restart kernel (0 0)" onClick={restart.run}>Restart</button>
      <Menu.Root modal={false}>
        <Menu.Trigger className="button export-button">Export <Chevron /></Menu.Trigger>
        <Menu.Portal>
          <Menu.Content className="menu" align="end" sideOffset={6} loop onCloseAutoFocus={backToNotebook}>
            {['exportPy', 'exportHtml', 'exportPdf', 'exportMd', 'exportClean'].map((id) => <CommandItem key={id} id={id} />)}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  )
}

export function TabBar({ home }: { home: boolean }) {
  return (
    <div className="bar">
      <Tabs home={home} />
      {!home && <Actions />}
    </div>
  )
}
