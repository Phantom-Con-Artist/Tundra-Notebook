// @vitest-environment jsdom
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, AgentTurn, ChatInfo } from '@shared/agent'
import { PersistenceService } from '../src/main/services/persistence-service'
import { chatTitle, findChats } from '@renderer/lib/chats'
import { connectAgents, useAgentStore } from '@renderer/stores/agent-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'

const turn = (prompt: string, over: Partial<AgentTurn> = {}): AgentTurn => ({ runId: 'r', agentId: 'codex', mode: 'edit', prompt, blocks: [{ kind: 'text', text: 'ok' }], status: 'done', startedAt: 1, ...over })

describe('chats in the database', () => {
  let dir: string
  let db: PersistenceService
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tundra-chats-'))
    db = new PersistenceService(join(dir, 't.db'))
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const save = (chatId: string, notebookId = 'n', title = chatId): void => db.saveChat({ chatId, notebookId, title, agentId: 'codex', turns: 1, thread: `[${JSON.stringify(chatId)}]` })

  it('a notebook keeps many, the newest first', async () => {
    save('a')
    await new Promise((r) => setTimeout(r, 5))
    save('b')
    save('c', 'other')
    expect(db.listChats('n').map((c) => c.id)).toEqual(['b', 'a'])
    expect(db.getChat('a')).toBe('["a"]')
    await new Promise((r) => setTimeout(r, 5))
    save('a')
    expect(db.listChats('n').map((c) => c.id)).toEqual(['a', 'b'])
  })
  it('a name given by the person outlives later messages', () => {
    save('a')
    db.renameChat('a', 'Mine')
    save('a', 'n', 'something else')
    expect(db.listChats('n')[0].title).toBe('Mine')
  })
  it('deleting one leaves the others', () => {
    save('a')
    save('b')
    db.deleteChat('a')
    expect(db.listChats('n').map((c) => c.id)).toEqual(['b'])
    expect(db.getChat('a')).toBeNull()
  })
  it('the one chat of earlier versions is kept, once', () => {
    db.close()
    const old = new DatabaseSync(join(dir, 't.db'))
    old.exec('CREATE TABLE agent_threads (notebook_id TEXT PRIMARY KEY, thread TEXT NOT NULL, updated_at TEXT NOT NULL)')
    const put = old.prepare('INSERT INTO agent_threads VALUES (?, ?, ?)')
    put.run('n', JSON.stringify([turn('Plot it'), turn('Again', { agentId: 'claude' })]), '2026-12-01T10:00:00.000Z')
    put.run('empty', '[]', '2026-12-01T10:00:00.000Z')
    put.run('odd', 'not json', '2026-12-01T10:00:00.000Z')
    old.close()
    db = new PersistenceService(join(dir, 't.db'))
    const [chat] = db.listChats('n')
    expect(chat).toMatchObject({ title: 'Plot it', agentId: 'claude', turns: 2, updatedAt: '2026-12-01T10:00:00.000Z' })
    expect(JSON.parse(db.getChat(chat.id)!)).toHaveLength(2)
    expect(db.listChats('empty')).toEqual([])
    expect(db.listChats('odd')).toEqual([])
    db.close()
    db = new PersistenceService(join(dir, 't.db'))
    expect(db.listChats('n')).toHaveLength(1)
  })
})

describe('names of chats', () => {
  it('the first thing asked, on one line', () => {
    expect(chatTitle([turn(''), turn('  Plot the\nlatency  ')])).toBe('Plot the latency')
    expect(chatTitle([turn('')])).toBe('Read the notebook')
    expect(chatTitle([turn('x'.repeat(300))]).length).toBeLessThanOrEqual(80)
  })
  it('are found by any of their words', () => {
    const chats = [{ title: 'Plot latency', agentId: 'codex' }, { title: 'Clean data', agentId: 'claude' }] as ChatInfo[]
    expect(findChats(chats, 'LATENCY plot')).toHaveLength(1)
    expect(findChats(chats, 'claude')).toHaveLength(1)
    expect(findChats(chats, ' ')).toHaveLength(2)
  })
})

describe('chats in the panel', () => {
  let saved: Map<string, { notebookId: string; title: string; thread: string; at: number }>
  let emit: (e: AgentEvent) => void
  let sent: Array<{ runId: string; history: unknown[]; opening: boolean }>
  let off: () => void
  let clock = 0
  const s = () => useAgentStore.getState()
  beforeEach(() => {
    saved = new Map()
    sent = []
    const none = (): (() => void) => () => {}
    ;(window as unknown as { tundra: unknown }).tundra = {
      onAgentEvent: (cb: typeof emit) => ((emit = cb), () => {}),
      onAgentActivity: none,
      onAgentChange: none,
      agentSend: vi.fn(async (x) => void sent.push(x)),
      agentChats: vi.fn(async (n: string) => [...saved].filter(([, c]) => c.notebookId === n).sort((a, b) => b[1].at - a[1].at).map(([id, c]) => ({ id, title: c.title, agentId: 'codex', turns: JSON.parse(c.thread).length, updatedAt: '' }))),
      agentLoad: vi.fn(async (id: string) => saved.get(id)?.thread ?? null),
      agentSave: vi.fn(async (c) => void saved.set(c.chatId, { ...c, at: ++clock })),
      agentRenameChat: vi.fn(async (id: string, title: string) => void (saved.get(id)!.title = title)),
      agentDeleteChat: vi.fn(async (id: string) => void saved.delete(id))
    }
    useAgentStore.setState({ threads: {}, chatIds: {}, chats: {}, loaded: new Set(), running: null })
    useNotebookStore.setState({ doc: { id: 'n', cells: [] } as never })
    off = connectAgents()
  })
  afterEach(() => off())
  const finish = (): void => emit({ type: 'finished', run_id: s().running!.runId, agent_id: 'codex', exit_code: 0, final_text: 'done', cancelled: false })
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  const say = async (text: string): Promise<void> => {
    await s().send('codex', text)
    finish()
    await settle()
  }

  it('a new chat keeps the old one, which can be continued with its history', async () => {
    await s().load('n')
    await say('first')
    const first = s().chatIds.n
    s().newChat('n')
    expect(s().threads.n).toEqual([])
    await say('second')
    expect(s().chats.n.map((c) => c.title)).toEqual(['second', 'first'])
    await s().openChat('n', first)
    expect(s().threads.n.map((t) => t.prompt)).toEqual(['first'])
    await say('more')
    expect(sent.at(-1)!.history).toHaveLength(1)
    expect(sent.at(-1)!.opening).toBe(false)
    expect(JSON.parse(saved.get(first)!.thread)).toHaveLength(2)
    expect(saved.size).toBe(2)
  })
  it('the last chat is there again when the notebook is opened', async () => {
    await s().load('n')
    await say('first')
    useAgentStore.setState({ threads: {}, chatIds: {}, chats: {}, loaded: new Set() })
    await s().load('n')
    expect(s().threads.n.map((t) => t.prompt)).toEqual(['first'])
    expect(saved.size).toBe(1)
  })
  it('a message is saved when sent, so quitting in the middle does not lose it', async () => {
    await s().load('n')
    await s().send('codex', 'long work')
    useAgentStore.setState({ threads: {}, chatIds: {}, chats: {}, loaded: new Set(), running: null })
    await s().load('n')
    expect(s().threads.n[0]).toMatchObject({ prompt: 'long work', status: 'stopped' })
  })
  it('nothing moves under an agent at work', async () => {
    await s().load('n')
    await say('first')
    const first = s().chatIds.n
    s().newChat('n')
    await s().send('codex', 'second')
    const second = s().chatIds.n
    s().newChat('n')
    await s().openChat('n', first)
    await s().deleteChat('n', second)
    expect(s().chatIds.n).toBe(second)
    expect(saved.has(second)).toBe(true)
    finish()
    expect(s().threads.n.map((t) => t.prompt)).toEqual(['second'])
  })
  it('a chat that arrives late does not push out a newer choice', async () => {
    await s().load('n')
    await say('first')
    const first = s().chatIds.n
    s().newChat('n')
    const slow = s().openChat('n', first)
    s().newChat('n')
    const mine = s().chatIds.n
    await slow
    expect(s().chatIds.n).toBe(mine)
    expect(s().threads.n).toEqual([])
  })
  it('deleting the open chat opens an empty one; rename shows at once', async () => {
    await s().load('n')
    await say('first')
    await s().renameChat('n', s().chatIds.n, 'Better name')
    expect(s().chats.n[0].title).toBe('Better name')
    const gone = s().chatIds.n
    await s().deleteChat('n', gone)
    expect(s().threads.n).toEqual([])
    expect(s().chatIds.n).not.toBe(gone)
    expect(s().chats.n).toEqual([])
    expect(saved.size).toBe(0)
  })
  it('an empty chat is never saved', async () => {
    await s().load('n')
    s().newChat('n')
    s().newChat('n')
    expect(saved.size).toBe(0)
  })
})
