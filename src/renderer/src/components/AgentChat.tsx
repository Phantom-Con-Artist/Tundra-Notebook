import { memo, useEffect, useMemo, useRef, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { lineDiff } from '@shared/history'
import type { AgentCellChange, AgentId, AgentTurn, ChatInfo, NoteItem, ThoughtItem, ToolItem, WorkItem } from '@shared/agent'
import type { DiscoveredCLI } from '@shared/types'
import * as act from '@renderer/lib/actions'
import { AGENT_NAMES, agentName, HANDLES, isChatAgent, mention } from '@renderer/lib/agents'
import { chatTitle } from '@renderer/lib/chats'
import { plain } from '@renderer/lib/failure'
import { renderMarkdown } from '@renderer/lib/markdown'
import { asText, safeSvgUrl } from '@renderer/lib/mime'
import { cellRef, groupText, liveText, nameCells, parseArgs, rowText, span, thoughtText, type CellRef } from '@renderer/lib/worklog'
import { undoCellChange, useAgentStore } from '@renderer/stores/agent-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { AgentMark } from './AgentMark'
import { ChatList, ChatRow } from './ChatList'
import { Diff } from './Diff'
import { Chevron } from './Icons'
import { ModelMenu } from './ModelMenu'
import { Ring } from './Ring'

const cellsNow = () => useNotebookStore.getState().doc?.cells ?? []
const idOf = (ref: CellRef): string | null => ('id' in ref ? (cellsNow().some((c) => c.id === ref.id) ? ref.id : null) : (cellsNow()[ref.index]?.id ?? null))
/** Cells are named by where they are now, the same number the notebook shows. */
nameCells((ref) => {
  if ('index' in ref) return `cell ${ref.index + 1}`
  const at = cellsNow().findIndex((c) => c.id === ref.id)
  return at < 0 ? 'a deleted cell' : `cell ${at + 1}`
})

/* --------------------------------------------------------------------- A turn */

const Text = memo(function Text({ text }: { text: string }) {
  return <div className="prose chat-prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
})

/** A cell an agent made does not say its id until the call returns. */
function refOf(tool: ToolItem): CellRef | null {
  const fromArgs = cellRef(parseArgs(tool.input))
  if (/insert_cell$/.test(tool.name) && tool.output) {
    const id = /"id":\s*"([\w-]+)"/.exec(tool.output)?.[1]
    if (id) return { id }
  }
  return fromArgs
}

interface RunAnswer {
  status?: string
  output?: string
  cell?: number
  warnings?: string[]
  nowOutOfDate?: string[]
  written?: Array<{ path: string; change: string }>
  error?: { name: string; message: string; line: number | null }
  cells?: RunAnswer[]
}

/** The answer the agent got, when it is one the app can read. */
function runAnswer(output: string | undefined): RunAnswer | null {
  try {
    const v: unknown = JSON.parse(output ?? '')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as RunAnswer) : null
  } catch {
    return null
  }
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Plots the cell drew, as the notebook holds them now. */
function Plots({ cellId }: { cellId: string }) {
  const outputs = useNotebookStore((s) => s.cellsById.get(cellId)?.outputs)
  const shown = useMemo(
    () =>
      (outputs ?? []).flatMap((o) => {
        if (o.output_type !== 'display_data' && o.output_type !== 'execute_result') return []
        const mime = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].find((m) => o.data?.[m])
        if (mime) return [`data:${mime};base64,${asText(o.data[mime]).replace(/[^A-Za-z0-9+/=]/g, '')}`]
        return o.data?.['image/svg+xml'] ? [safeSvgUrl(asText(o.data['image/svg+xml']))] : []
      }),
    [outputs]
  )
  return shown.slice(0, 4).map((src, i) => <img key={i} className="work-plot" src={src} alt="Plot from this cell" />)
}

/** What the cell printed, live while it runs and as the agent saw it afterwards. */
function CellOutput({ tool, cellId }: { tool: ToolItem; cellId: string | null }) {
  const live = useNotebookStore((s) => (cellId && tool.status === 'running' ? s.cellsById.get(cellId)?.outputs : undefined))
  const answer = useMemo(() => (tool.status === 'running' ? null : runAnswer(tool.output)), [tool.status, tool.output])
  const text = useMemo(() => {
    if (tool.status !== 'running') {
      if (!answer) return plain(tool.output ?? '')
      const many = Array.isArray(answer.cells) ? answer.cells : null
      return many ? many.map((c) => `cell ${c.cell}: ${c.status}${c.output ? `\n${c.output}` : ''}`).join('\n') : typeof answer.output === 'string' ? answer.output : ''
    }
    return (live ?? [])
      .map((o) => (o.output_type === 'stream' ? asText(o.text) : o.output_type === 'error' ? `${o.ename}: ${o.evalue}` : asText(o.data?.['text/plain'])))
      .join('')
  }, [live, tool.output, tool.status, answer])
  const box = useRef<HTMLPreElement | null>(null)
  useEffect(() => {
    if (box.current && tool.status === 'running') box.current.scrollTop = box.current.scrollHeight
  }, [text, tool.status])
  return (
    <>
      {answer?.error && <p className="work-note"><b className="say-error">{String(answer.error.name)}</b> {String(answer.error.message ?? '')}{answer.error.line ? `, line ${answer.error.line}` : ''}</p>}
      {text.trim() ? (
        <pre ref={box} className="work-output" tabIndex={0} aria-label="Cell output">{text.trimEnd()}</pre>
      ) : (
        tool.status === 'running' && <p className="meta">No output yet</p>
      )}
      {cellId && tool.status !== 'running' && <Plots cellId={cellId} />}
      {list(answer?.warnings).map((w) => <p key={w} className="work-note say-stale">{w}</p>)}
      {list(answer?.nowOutOfDate).length > 0 && <p className="work-note">Now out of date: {list(answer?.nowOutOfDate).join(', ')}</p>}
      {Array.isArray(answer?.written) && answer.written.length > 0 && <p className="work-note">Files: {answer.written.map((f) => `${String(f.path)} (${String(f.change)})`).join(', ')}</p>}
    </>
  )
}

const ToolRow = memo(function ToolRow({ tool }: { tool: ToolItem }) {
  const runsCell = /run_cells?$|tundra_wait$|read_output$/.test(tool.name) || /run_cell/.test(tool.input ?? '')
  const [open, setOpen] = useState<boolean | null>(null)
  const row = rowText(tool)
  const ref = refOf(tool)
  const cellId = ref ? idOf(ref) : null
  const shown = open ?? runsCell
  const ms = tool.endedAt !== undefined ? tool.endedAt - tool.startedAt : 0
  const more = Boolean(tool.input || tool.output)
  const state = tool.status === 'running' ? 'running' : tool.status === 'done' ? 'fresh' : 'error'
  const text = useNotebookStore((s) => Boolean(cellId && s.cellsById.get(cellId)?.cell_type === 'markdown'))
  const object = ref && /^cell |^a cell$/.test(row.object) && cellId ? `cell ${cellsNow().findIndex((c) => c.id === cellId) + 1}` : row.object
  return (
    <div className="work-row">
      <Ring state={state} />
      <span className="work-say">
        {row.lead}{' '}
        {cellId ? (
          <button type="button" className="link" onClick={() => useUiStore.getState().select(cellId)}>{object}</button>
        ) : (
          <span className={row.mono ? 'mono' : undefined} title={row.full || undefined}>{object}</span>
        )}
        {text && cellId && <span className="meta"> text</span>}
        {row.outcome && <span className="say-error"> {row.outcome}</span>}
        {tool.status === 'error' && !row.outcome && <span className="say-error"> Failed</span>}
      </span>
      {ms >= 1950 && <span className="meta">{span(ms)}</span>}
      {more && <button type="button" className="link work-more" aria-expanded={shown} onClick={() => setOpen(!shown)}>{shown ? 'Hide' : runsCell ? 'Output' : 'Details'}</button>}
      {tool.changes && (
        <div className="work-detail">
          {tool.changes.map((c) => <ChangeCard key={c.cellId + c.kind} change={c} />)}
        </div>
      )}
      {shown && (
        <div className="work-detail">
          {runsCell ? <CellOutput tool={tool} cellId={cellId} /> : <Details tool={tool} />}
        </div>
      )}
    </div>
  )
})

const CHANGE = { added: 'Added', removed: 'Deleted', changed: 'Edited', moved: 'Moved' }

/** The code an agent wrote, as a diff, with a way back. */
function ChangeCard({ change: c }: { change: AgentCellChange }) {
  const number = useNotebookStore((s) => (s.doc?.cells.findIndex((x) => x.id === c.cellId) ?? -1) + 1)
  const current = useNotebookStore((s) => s.cellsById.get(c.cellId)?.source)
  const [open, setOpen] = useState(true)
  const lines = useMemo(() => lineDiff(c.before, c.after), [c.before, c.after])
  const plus = lines.filter((l) => l.kind === 'add').length
  const minus = lines.filter((l) => l.kind === 'del').length
  const canUndo = c.kind === 'removed' ? current === undefined : c.kind !== 'moved' && current === c.after
  return (
    <div className="change">
      <div className="change-head">
        <span>{CHANGE[c.kind]}</span>
        {number > 0 ? (
          <button type="button" className="link" onClick={() => useUiStore.getState().select(c.cellId)}>cell {number}</button>
        ) : (
          <span>cell {c.number}</span>
        )}
        <span className="meta">{c.cellType === 'markdown' ? 'text' : c.cellType}</span>
        {(plus > 0 || minus > 0) && <span className="change-count"><span aria-label={`${plus} lines added`}>+{plus}</span> <span aria-label={`${minus} lines removed`}>−{minus}</span></span>}
        <span className="grow" />
        {canUndo && <button type="button" className="link" onClick={() => void undoCellChange(c)}>{c.kind === 'removed' ? 'Put back' : 'Undo'}</button>}
        {c.kind !== 'moved' && <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Diff'}</button>}
      </div>
      {open && c.kind !== 'moved' && <Diff before={c.before} after={c.after} />}
    </div>
  )
}

function Details({ tool }: { tool: ToolItem }) {
  const args = parseArgs(tool.input)
  const source = typeof args.source === 'string' ? args.source : null
  const asked = source ?? (Object.keys(args).length ? Object.entries(args).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n') : tool.target)
  return (
    <>
      {asked && <pre className="work-output" tabIndex={0} aria-label={source ? 'Code written' : 'Request'}>{asked}</pre>}
      {tool.output && !source && <pre className="work-output" tabIndex={0} aria-label="Answer">{plain(tool.output)}</pre>}
    </>
  )
}

function ThoughtRow({ thought }: { thought: ThoughtItem }) {
  const [open, setOpen] = useState(false)
  const text = thought.text.trim()
  return (
    <div className="work-row">
      <Ring state={thought.endedAt === undefined ? 'running' : 'not_run'} />
      <span className="work-say">{thoughtText(thought)}</span>
      {text && <button type="button" className="link work-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>}
      {open && <p className="work-detail work-thought">{text.replace(/\*\*(.+?)\*\*/g, '$1')}</p>}
    </div>
  )
}

const Note = ({ note }: { note: NoteItem }) => <p className={note.isError ? 'work-note say-error' : 'work-note'}>{note.text}</p>

function Work({ items, live }: { items: WorkItem[]; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null)
  if (!live && items.every((i) => i.kind === 'note')) return items.map((i) => <Note key={i.id} note={i as NoteItem} />)
  const expanded = open ?? live
  const errors = items.filter((i): i is NoteItem => i.kind === 'note' && Boolean(i.isError))
  return (
    <div className="agent-work">
      <button type="button" className="work-title" aria-expanded={expanded} onClick={() => setOpen(!expanded)}>
        <span>{live ? (liveText(items) ?? 'Working') : groupText(items)}</span> <Chevron />
      </button>
      {expanded
        ? items.map((i) => (i.kind === 'tool' ? <ToolRow key={i.id} tool={i} /> : i.kind === 'thought' ? <ThoughtRow key={i.id} thought={i} /> : <Note key={i.id} note={i} />))
        : (
            <>
              {items.flatMap((i) => (i.kind === 'tool' ? (i.changes ?? []).map((c) => <ChangeCard key={i.id + c.cellId + c.kind} change={c} />) : []))}
              {errors.map((e) => <Note key={e.id} note={e} />)}
            </>
          )}
    </div>
  )
}

function useSeconds(on: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

function Turn({ turn }: { turn: AgentTurn }) {
  const running = turn.status === 'running'
  const now = useSeconds(running)
  const took = span((turn.finishedAt ?? now) - turn.startedAt) || '1s'
  const u = turn.usage
  const tokens = u ? u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens : 0
  return (
    <article className="turn">
      {turn.prompt && <p className="turn-ask">{turn.prompt}</p>}
      <p className="meta turn-meta">
        <AgentMark id={turn.agentId} /> {AGENT_NAMES[turn.agentId]}
        {turn.model && ` (${turn.model})`}, {running ? `working, ${took}` : turn.status === 'error' ? `failed after ${took}` : turn.status === 'stopped' ? `stopped after ${took}` : `worked for ${took}`}
        {turn.mode === 'ask' && ', read only'}
        {!running && tokens > 0 && `, ${tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : tokens} tokens`}
        {!running && u?.cost_usd ? `, $${u.cost_usd.toFixed(u.cost_usd < 0.1 ? 3 : 2)}` : ''}
      </p>
      {turn.blocks.map((b, i) => (b.kind === 'text' ? <Text key={i} text={b.text} /> : <Work key={i} items={b.items} live={running && i === turn.blocks.length - 1} />))}
      {running && turn.blocks.length === 0 && <p className="meta" role="status">Starting</p>}
    </article>
  )
}

/* ------------------------------------------------------------------- The panel */

/** Some agents only learn about a server through their own settings, so ask first. */
async function connectAgent(cli: DiscoveredCLI): Promise<boolean> {
  const command = await act.guard(window.tundra.connectCommand(cli.id))
  if (!command) return false
  const answer = await useUiStore.getState().ask({
    title: `Connect ${cli.name} to Tundra?`,
    body: `${cli.name} learns about a notebook connection only through its own settings. This runs, once: ${command}`,
    actions: [{ label: 'Connect', value: 'yes' }]
  })
  if (answer !== 'yes') return false
  if ((await act.guard(window.tundra.connectCli(cli.id).then(() => true))) !== true) return false
  await useNotebookStore.getState().scanClis()
  return true
}

const NONE: AgentTurn[] = []
const NO_CHATS: ChatInfo[] = []

export function AgentChat() {
  const doc = useNotebookStore((s) => s.doc?.id ?? '')
  const name = useNotebookStore((s) => s.doc?.name.replace(/\.ipynb$/, '') ?? '')
  const clis = useNotebookStore((s) => s.clis)
  const mcp = useNotebookStore((s) => s.mcp)
  const turns = useAgentStore((s) => s.threads[doc] ?? NONE)
  const running = useAgentStore((s) => s.running)
  const chosen = useAgentStore((s) => s.agentId)
  const agents = useMemo(() => (clis ?? []).filter((c) => isChatAgent(c.id)), [clis])
  const agentId = (chosen && agents.some((a) => a.id === chosen) ? chosen : (agents.find((a) => a.connected) ?? agents[0])?.id) as AgentId | undefined
  const chats = useAgentStore((s) => s.chats[doc] ?? NO_CHATS)
  const chatId = useAgentStore((s) => s.chatIds[doc])
  const [listing, setListing] = useState(false)
  useEffect(() => {
    setListing(false)
    if (doc) void useAgentStore.getState().load(doc)
  }, [doc])
  const working = running?.notebookId === doc
  const title = chats.find((c) => c.id === chatId)?.title ?? (turns.length ? chatTitle(turns) : 'New chat')

  const list = useRef<HTMLDivElement | null>(null)
  const stick = useRef(true)
  useEffect(() => {
    if (list.current && stick.current) list.current.scrollTop = list.current.scrollHeight
  }, [turns])

  const start = async (id: AgentId, prompt: string): Promise<void> => {
    const cli = agents.find((a) => a.id === id)
    if (!cli || running) return
    if (cli.needsConnect && !cli.connected && !(await connectAgent(cli))) return
    stick.current = true
    setListing(false)
    await useAgentStore.getState().send(id, prompt)
  }

  if (!mcp.running) return <p className="agents-note">The notebook connection is off, so agents cannot reach the notebook.</p>
  return (
    <div className="chat">
      {(chats.length > 0 || turns.length > 0) && (
        <div className="chat-bar">
          <button type="button" className="chip" aria-pressed={listing} aria-expanded={listing} title="Chats kept for this notebook" onClick={() => setListing(!listing)}>
            Chats <span className="meta">{chats.length}</span>
          </button>
          <span className="chat-name" title={title}>{listing || !turns.length ? '' : title}</span>
          <button type="button" className="chip" disabled={working || turns.length === 0} title={working ? 'An agent is working in this chat' : 'Start another chat. This one is kept'} onClick={() => { useAgentStore.getState().newChat(doc); setListing(false) }}>New chat</button>
        </div>
      )}
      {listing ? <ChatList doc={doc} onClose={() => setListing(false)} /> : <div
        ref={list}
        className="chat-list"
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        {turns.length === 0 && (
          <div className="chat-start">
            <p>An agent reads <b>{name}</b> first. If it is empty it asks what you want to make; if not, it says what it found and waits for you.</p>
            {clis === null ? (
              <p className="meta" role="status">Looking for agents</p>
            ) : agents.length === 0 ? (
              <p className="meta">No agents were found on this machine.</p>
            ) : (
              <ul className="chat-agents">
                {agents.map((c) => (
                  <li key={c.id} className="chat-agent-row">
                    <button type="button" className="chat-agent" disabled={running !== null} onClick={() => void start(c.id as AgentId, '')}>
                      <AgentMark id={c.id} />
                      <span className="grow">Start with {c.name}</span>
                      {c.needsConnect && !c.connected && <span className="meta">connect once</span>}
                    </button>
                    {(!c.needsConnect || c.connected) && <ModelMenu id={c.id as AgentId} side="bottom" />}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {turns.length === 0 && chats.length > 0 && (
          <section className="chat-continue" aria-label="Continue">
            <h3 className="group-name">Continue</h3>
            <ul className="chat-rows">
              {chats.slice(0, 3).map((c) => (
                <li key={c.id} className="chat-row">
                  <ChatRow chat={c} locked={working} onOpen={() => void useAgentStore.getState().openChat(doc, c.id)} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {turns.map((t) => <Turn key={t.runId} turn={t} />)}
      </div>}
      {agentId && <Composer agents={agents} agentId={agentId} doc={doc} send={start} />}
    </div>
  )
}

interface ComposerProps {
  agents: DiscoveredCLI[]
  agentId: AgentId
  doc: string
  send: (id: AgentId, prompt: string) => Promise<void>
}

function Composer({ agents, agentId, doc, send }: ComposerProps) {
  const [text, setText] = useState('')
  const mode = useAgentStore((s) => s.mode)
  const withCell = useAgentStore((s) => s.withCell)
  const running = useAgentStore((s) => s.running)
  const elsewhere = running !== null && running.notebookId !== doc
  const number = useNotebookStore((s) => (s.doc?.cells.findIndex((c) => c.id === useUiStore.getState().selectedId) ?? -1) + 1)
  const selected = useUiStore((s) => s.selectedId)
  const box = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = '0'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])
  const submit = (): void => {
    const { agentId: to, rest } = mention(text)
    if (!rest || running) return
    if (to && !agents.some((a) => a.id === to)) return useNotebookStore.getState().notify(`${agentName(to)} was not found on this machine.`)
    setText('')
    void send(to ?? agentId, rest)
  }
  const flip = (): void => useAgentStore.setState({ mode: mode === 'ask' ? 'edit' : 'ask' })
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <textarea
        ref={box}
        rows={1}
        aria-label="Message to the agent"
        title="Enter sends, Ctrl+Enter starts a new line"
        placeholder={running ? (elsewhere ? 'An agent is working in another notebook' : 'Working. You can write the next message now') : 'Ask, or say what to change. @agy picks an agent'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey) {
            e.preventDefault()
            // Typed, not set, so that undo knows it; the page's own Ctrl+Enter must not run a cell
            if (e.ctrlKey || e.metaKey) {
              e.stopPropagation()
              document.execCommand('insertText', false, '\n')
            } else submit()
          } else if (e.key === 'Tab' && e.shiftKey) {
            e.preventDefault()
            flip()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            act.focusNotebook()
          }
        }}
      />
      <div className="composer-bar">
        <div className="composer-with">
          <Menu.Root modal={false}>
            <Menu.Trigger className="chip" title="Which agent answers"><AgentMark id={agentId} /> {AGENT_NAMES[agentId]} <Chevron /></Menu.Trigger>
            <Menu.Portal>
              <Menu.Content className="menu" align="start" side="top" sideOffset={6} loop onCloseAutoFocus={(e) => { e.preventDefault(); box.current?.focus() }}>
                {agents.map((a) => (
                  <Menu.Item key={a.id} className="menu-item" onSelect={() => useAgentStore.setState({ agentId: a.id as AgentId })}>
                    <span><AgentMark id={a.id} /> {a.name}</span>
                    <kbd>@{HANDLES[a.id as AgentId]}</kbd>
                  </Menu.Item>
                ))}
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
          <ModelMenu id={agentId} side="top" onClose={(e) => { e.preventDefault(); box.current?.focus() }} />
          <button type="button" className="chip" aria-pressed={mode === 'edit'} title="Ask: it can read the notebook. Edit: it can change and run cells. Shift+Tab switches" onClick={flip}>
            {mode === 'ask' ? 'Ask, read only' : 'Edit'}
          </button>
          {selected && number > 0 && (
            <button type="button" className="chip" aria-pressed={withCell} title="Point the agent at the selected cell" onClick={() => useAgentStore.setState({ withCell: !withCell })}>
              {withCell ? 'About' : 'Add'} cell {number}
            </button>
          )}
        </div>
        {running && !elsewhere ? (
          <button type="button" className="button danger" onClick={() => useAgentStore.getState().cancel()}>Stop</button>
        ) : (
          <button type="submit" className="button primary" disabled={!text.trim() || running !== null}>Send</button>
        )}
      </div>
    </form>
  )
}
