import { useEffect, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { guard } from '@renderer/lib/actions'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { AgentChat } from './AgentChat'
import { AgentMark } from './AgentMark'
import { AgainIcon, CrossIcon } from './Icons'
import { ResizeHandle } from './ResizeHandle'

function terminalTheme() {
  const probe = document.createElement('canvas').getContext('2d')!
  const swatch = document.createElement('i')
  document.body.append(swatch)
  // xterm reads neither oklch() nor light-dark(), so let the browser resolve each token to rgb
  const rgb = (name: string): string => {
    swatch.style.color = `var(${name})`
    probe.fillStyle = getComputedStyle(swatch).color
    probe.clearRect(0, 0, 1, 1)
    probe.fillRect(0, 0, 1, 1)
    const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
    return `rgb(${r}, ${g}, ${b})`
  }
  const ink = rgb('--ink')
  const theme = {
    background: rgb('--lit'),
    foreground: ink,
    cursor: ink,
    cursorAccent: rgb('--lit'),
    selectionBackground: rgb('--select'),
    black: rgb('--faint'),
    red: rgb('--error'),
    green: rgb('--fresh'),
    yellow: rgb('--stale'),
    blue: rgb('--syn-function'),
    magenta: rgb('--syn-keyword'),
    cyan: rgb('--running'),
    white: ink
  }
  swatch.remove()
  return theme
}

/** The agents' own interfaces, for those who prefer them. Kept alive while hidden. */
function AgentTerminal({ open }: { open: boolean }) {
  const mcp = useNotebookStore((s) => s.mcp)
  const clis = useNotebookStore((s) => s.clis)
  const [active, setActive] = useState<string | null>(null)
  const host = useRef<HTMLDivElement | null>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const dispose = useRef<(() => void) | null>(null)

  // Created on first open and kept, so closing the panel never loses a session
  useEffect(() => {
    if (!open || term.current || !host.current) return
    const t = new Terminal({
      theme: terminalTheme(),
      fontFamily: '"Commit Mono", ui-monospace, monospace',
      fontSize: 14,
      cursorBlink: false
    })
    // The key that opens this panel also closes it
    t.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.key === '`'))
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(host.current)
    t.onData((d) => window.tundra.writePty(d))
    const recolor = (): void => {
      t.options.theme = terminalTheme()
    }
    const media = matchMedia('(prefers-color-scheme: dark)')
    media.addEventListener('change', recolor)
    window.addEventListener('tundra-theme', recolor)
    const offData = window.tundra.onPtyData((d) => t.write(d))
    const offExit = window.tundra.onPtyExit((code) => {
      t.writeln(`\r\nEnded with code ${code}.`)
      setActive(null)
      useAgentStore.setState({ terminalAgent: null })
    })
    term.current = t
    fit.current = f
    dispose.current = () => {
      offData()
      offExit()
      media.removeEventListener('change', recolor)
      window.removeEventListener('tundra-theme', recolor)
      t.dispose()
      term.current = null
    }
  }, [open])
  useEffect(() => () => dispose.current?.(), [])

  useEffect(() => {
    if (!open || !host.current) return
    const refit = (): void => {
      if (!term.current || !host.current?.clientWidth) return
      fit.current?.fit()
      window.tundra.resizePty(term.current.cols, term.current.rows)
    }
    const observer = new ResizeObserver(refit)
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [open])

  const launch = async (id: string, label: string): Promise<void> => {
    if (active) {
      const answer = await useUiStore.getState().ask({
        title: `Stop ${active}?`,
        body: 'Only one agent runs at a time.',
        actions: [{ label: 'Stop and switch', value: 'yes', danger: true }]
      })
      if (answer !== 'yes') return
    }
    term.current?.reset()
    if (!(await guard(window.tundra.launchCli(id)))) return
    setActive(label)
    useAgentStore.setState({ terminalAgent: id === 'shell' ? null : id })
    if (term.current) window.tundra.resizePty(term.current.cols, term.current.rows)
    term.current?.focus()
  }

  return (
    <div className="agent-terminal" hidden={!open}>
      <div className="agent-list">
        {clis === null && <span className="meta" role="status">Looking for agents</span>}
        {clis?.map((c) => (
          <button key={c.id} type="button" className="button framed" title={c.version} onClick={() => void launch(c.id, c.name)}>
            <AgentMark id={c.id} /> {c.name}
          </button>
        ))}
        <button type="button" className="button framed" onClick={() => void launch('shell', 'the shell')}>Shell</button>
      </div>
      <div className="agents-bar">
        <span role="status">
          {active ? `Running ${active}` : 'Nothing running'}
          {mcp.lastToolCall && `, last used ${mcp.lastToolCall.tool.replace('tundra_', '').replaceAll('_', ' ')}`}
        </span>
        {active && (
          <button type="button" className="link" onClick={() => void guard(window.tundra.killPty()).then(() => { setActive(null); useAgentStore.setState({ terminalAgent: null }) })}>
            Stop
          </button>
        )}
      </div>
      <div ref={host} className="terminal" />
    </div>
  )
}

export function AgentPanel() {
  const open = useUiStore((s) => s.agentsOpen)
  const view = useUiStore((s) => s.agentView)
  const scan = useNotebookStore((s) => s.scanClis)
  const follow = useAgentStore((s) => s.follow)
  const diffs = useAgentStore((s) => s.showDiffs)
  const set = (agentView: 'chat' | 'terminal'): void => useUiStore.setState({ agentView })
  return (
    <aside className="dock dock-right" hidden={!open} aria-label="Agents">
      <ResizeHandle name="right" label="Agents panel" edge="left" />
      <div className="dock-head">
        <h2>Agents</h2>
        <button type="button" className="head-toggle" aria-pressed={follow} title="Scroll to the cell an agent is working on" onClick={() => useAgentStore.setState({ follow: !follow })}>Follow</button>
        <button type="button" className="head-toggle" aria-pressed={diffs} title="Show agent changes inside the notebook" onClick={() => useAgentStore.setState({ showDiffs: !diffs })}>Diffs</button>
        <span className="head-split" aria-hidden="true" />
        <button type="button" className="head-toggle" aria-pressed={view === 'chat'} onClick={() => set('chat')}>Chat</button>
        <button type="button" className="head-toggle" aria-pressed={view === 'terminal'} onClick={() => set('terminal')}>Terminal</button>
        <button type="button" className="icon" aria-label="Look for agents again" title="Look for agents again" onClick={() => void scan()}>
          <AgainIcon />
        </button>
        <button type="button" className="icon" aria-label="Close" title="Close (Ctrl+`)" onClick={() => useUiStore.setState({ agentsOpen: false })}>
          <CrossIcon />
        </button>
      </div>
      {view === 'chat' && <AgentChat />}
      <AgentTerminal open={open && view === 'terminal'} />
    </aside>
  )
}
