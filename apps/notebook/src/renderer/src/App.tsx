import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { AgentPanel } from './components/AgentPanel'
import { Cell, InsertBar } from './components/Cell'
import { Dialogs, Notices } from './components/Dialogs'
import { LeftDock } from './components/LeftDock'
import { CellMenu } from './components/Menus'
import { NotebookMap } from './components/NotebookMap'
import { Palette } from './components/Palette'
import { Threads } from './components/Sequence'
import { StatusBar } from './components/StatusBar'
import { TabBar } from './components/TabBar'
import { TitleBar } from './components/TitleBar'
import { Vault } from './components/Vault'
import { insertAt, runCommand } from './lib/actions'
import { available, globalCommand, where } from './lib/commands'
import { commandFor, isDoubleKey } from './lib/keymap'
import { connectAgents, useAgentStore } from './stores/agent-store'
import { connect, isPlaceholder, useActiveSession, useActiveSessionId, useNotebookStore } from './stores/notebook-store'
import { applyTheme, useUiStore, type Theme } from './stores/ui-store'

const DOUBLE_MS = 600

/** Single-letter commands must never fire while someone is typing or using a control. */
function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  if (!el?.closest) return false
  // Letters act on cells only from the page itself, never from toolbars or panels
  if (el !== document.body && !el.closest('.page')) return true
  if ((e.key === 'Enter' || e.key === ' ') && el.closest('button, a')) return true
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"], .cm-panel'))
}

function useKeyboard(): void {
  useEffect(() => {
    let last: { key: string; at: number } | null = null
    const onKey = (e: KeyboardEvent): void => {
      const ui = useUiStore.getState()
      if (ui.confirm || ui.promptRequest || ui.shortcutsOpen || ui.palette) return
      const command = globalCommand(e)
      // A terminal owns every key typed into it, except the one that closes its panel
      if ((e.target as HTMLElement | null)?.closest?.('.terminal') && command?.id !== 'agents') return
      if (command) {
        e.preventDefault()
        if (available(command)) command.run()
        return
      }
      if (where() === 'vault' || e.defaultPrevented || isTyping(e)) return
      const previous = last && e.timeStamp - last.at < DOUBLE_MS ? last.key : null
      const onPage = commandFor(e, previous)
      last = isDoubleKey(e.key) && !onPage ? { key: e.key, at: e.timeStamp } : null
      if (!onPage) return
      e.preventDefault()
      runCommand(onPage)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export default function App() {
  const loaded = useNotebookStore((s) => s.doc !== null)
  const docId = useNotebookStore((s) => s.doc?.id)
  const name = useNotebookStore((s) => s.doc?.name.replace(/\.ipynb$/, '') ?? '')
  const ids = useNotebookStore(useShallow((s) => s.doc?.cells.map((c) => c.id) ?? []))
  const titled = useNotebookStore((s) => s.doc?.cells.some((c) => c.cell_type === 'markdown' && /^#\s/m.test(c.source)) ?? false)
  const session = useActiveSession()
  const view = useUiStore((s) => s.view)
  const numbered = useUiStore((s) => s.agentsOpen || s.side === 'sequence' || s.side === 'flow' || s.side === 'history' || s.side === 'git')
  const activeSession = useActiveSessionId()
  const reading = useAgentStore((s) => s.touching['']?.sessionId === activeSession)
  const [sheet, setSheet] = useState<HTMLElement | null>(null)
  // The Vault is shown when chosen, and whenever no real notebook is active
  const home = isPlaceholder(session) || view === 'home'
  useKeyboard()

  useEffect(() => {
    void window.tundra.getPreferences().then((p) => {
      const theme = p.theme as Theme
      if (theme === 'light' || theme === 'dark') {
        applyTheme(theme)
        useUiStore.setState({ theme })
      }
    })
    const offs = [connect(), connectAgents()]
    return () => offs.forEach((off) => off())
  }, [])

  // Keep a valid selection when the notebook changes under us
  useEffect(() => {
    const { selectedId, select } = useUiStore.getState()
    if (!selectedId || !ids.includes(selectedId)) select(ids[0] ?? null)
  }, [ids])

  // Told outside the Git panel, since the person may be anywhere when a terminal changes the file
  useEffect(
    () =>
      window.tundra.onGitOutside(({ sessionId, file, kind }) => {
        const nb = useNotebookStore.getState()
        const tab = nb.sessions.find((s) => s.sessionId === sessionId)
        const what = kind === 'conflict' ? `${file} now holds merge conflict marks.` : kind === 'foreign' ? `${file} was replaced by something Tundra cannot read.` : `${file} was changed outside Tundra.`
        nb.notify(tab && !tab.isActive ? `${tab.name}: ${what}` : what, {
          label: 'Review in Git',
          run: () => {
            const open = (): void => useUiStore.setState({ side: 'git', lastSide: 'git' })
            if (tab && !tab.isActive) void window.tundra.switchSession(sessionId).then(open)
            else open()
          }
        })
      }),
    []
  )

  useEffect(() => {
    document.title = home || !name ? 'Tundra' : `${name} - Tundra`
  }, [name, home])

  if (!loaded) return <p className="app-wait" role="status">Opening Tundra</p>
  return (
    <div className="app" data-view={home ? 'vault' : 'notebook'}>
      <TitleBar home={home} />
      <TabBar home={home} />
      {home && <Vault />}
      <div className="work" hidden={home}>
        <LeftDock />
        <main className="page" key={docId} data-numbered={numbered || undefined} data-agent-reading={reading || undefined}>
          {!titled && <h1 className="sr">{name}</h1>}
          <div className="sheet" ref={setSheet}>
            <InsertBar after={null} />
            <Threads sheet={sheet} />
            {ids.map((id) => (
              <Cell key={id} cellId={id} />
            ))}
            {ids.length === 0 && (
              <p className="sheet-none">
                This notebook has no cells.{' '}
                <button type="button" className="link" onClick={() => void insertAt(0)}>Add a code cell</button>
              </p>
            )}
          </div>
        </main>
        <NotebookMap />
        <AgentPanel />
      </div>
      <StatusBar home={home} />
      <CellMenu />
      <Palette />
      <Notices />
      <Dialogs />
    </div>
  )
}
