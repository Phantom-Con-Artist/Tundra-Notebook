import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { TundraMcpServer } from '../src/main/mcpServer'
import { Arctic } from '../src/main/services/arctic'
import { CellHistory } from '../src/main/services/cell-history'
import { GitBranches } from '../src/main/services/git-branches'
import { GitDesk } from '../src/main/services/git-desk'
import { GitService } from '../src/main/services/git-service'
import { PersistenceService } from '../src/main/services/persistence-service'
import { PyCopy } from '../src/main/services/py-copy'
import { RunLedger } from '../src/main/services/run-ledger'
import { SessionManager, type NotebookSession } from '../src/main/services/session-manager'
import { phrase } from '../src/renderer/src/lib/worklog'
vi.mock('electron', () => ({ BrowserWindow: class {} }))

const arctic = new Arctic(join(process.cwd(), 'resources/arctic/worker.cjs'))
let dir: string
let home: string | undefined
let t: { sessions: SessionManager; persistence: PersistenceService; desk: GitDesk; sess: NotebookSession; busy: { on: boolean }; history: CellHistory }
const nb = (): string => join(dir, 'n.ipynb')
const sh = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const cell = (id: string, source: string, out = `out ${id}`) => ({ id, cell_type: 'code' as const, source, metadata: { tundra: { run: { codeHash: source, ranAt: 'then' } } }, execution_count: 1, outputs: [{ output_type: 'stream' as const, name: 'stdout' as const, text: out }] })
const set = (...cells: ReturnType<typeof cell>[]): void => t.sess.store.replaceCells(cells)
const now = (): string[] => t.sess.store.getDocument().cells.map((c) => `${c.id}=${c.source}`)

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tundra-desk-'))
  home = process.env.HOME
  process.env.HOME = dir
  writeFileSync(join(dir, '.gitconfig'), '[user]\n name = T\n email = t@example.com\n[init]\n defaultBranch = main\n')
  writeFileSync(nb(), JSON.stringify({ cells: [cell('a', '1'), cell('b', '2')], metadata: {}, nbformat: 4, nbformat_minor: 5 }))
  const persistence = new PersistenceService(':memory:')
  const sessions = new SessionManager({ persistence, autosaveDelayMs: 0 })
  const history = new CellHistory(persistence.getDatabase(), new RunLedger(persistence.getDatabase()), sessions)
  const copy = new PyCopy(arctic, persistence)
  const git = new GitService(copy)
  const busy = { on: false }
  const desk = new GitDesk({ sessions, git, branches: new GitBranches(git, copy), copy, history, vaultRoot: () => dir, isBusy: () => busy.on })
  const sess = await sessions.openFileInSession(nb(), false)
  t = { sessions, persistence, desk, sess, busy, history }
  await desk.init(sess)
  await desk.commit(sess, 'start')
})
afterEach(() => {
  t.sessions.disposeAll()
  t.persistence.close()
  process.env.HOME = home
  rmSync(dir, { recursive: true, force: true })
})
afterAll(() => arctic.dispose())

describe('output across branches', () => {
  it('of a cell only one branch has comes back with it, even after a restart', async () => {
    await t.desk.createBranch(t.sess, 'side')
    set(cell('a', '1'), cell('b', '2'), cell('only', 'here', 'precious'))
    await t.desk.commit(t.sess, 'side')
    await t.desk.switchBranch(t.sess, 'main')
    expect(now()).toEqual(['a=1', 'b=2'])
    t.sessions.closeSession(t.sess.sessionId)
    t.sess = await t.sessions.openFileInSession(nb(), false)
    await t.desk.switchBranch(t.sess, 'side')
    const only = t.sess.store.getCell('only')!
    expect(only).toMatchObject({ source: 'here', execution_count: 1, metadata: { tundra: { run: { codeHash: 'here' } } } })
    expect(JSON.stringify(only.outputs)).toContain('precious')
  })
  it('that belongs to other code stays with it, so it shows as old', async () => {
    await t.desk.createBranch(t.sess, 'side')
    set(cell('a', '1'))
    await t.desk.commit(t.sess, 'dropped b')
    await t.desk.switchBranch(t.sess, 'main')
    expect(t.sess.store.getCell('b')!.metadata.tundra?.run?.codeHash).toBe('2')
    set(cell('a', '1'), cell('b', 'two', 'old'))
    await t.desk.commit(t.sess, 'changed')
    await t.desk.switchBranch(t.sess, 'side')
    sh('branch', '-f', 'third', 'main~1')
    await t.desk.switchBranch(t.sess, 'third')
    expect(t.sess.store.getCell('b')).toMatchObject({ source: '2', metadata: { tundra: { run: { codeHash: 'two' } } } })
  })
  it('is kept within limits and goes when history is cleared', () => {
    const doc = t.sess.store.getDocument()
    const big = Array.from({ length: 260 }, (_, i) => cell(`k${i}`, 'x'))
    t.history.keepOutputs(doc.id, big)
    expect(t.history.keptOutputs(doc.id, 'k0')).toBeNull()
    expect(t.history.keptOutputs(doc.id, 'k259')).toMatchObject({ execution_count: 1 })
    t.history.keepOutputs(doc.id, [cell('huge', 'x', 'y'.repeat(20_000_000))])
    expect(t.history.keptOutputs(doc.id, 'huge')).toBeNull()
    t.history.clear()
    expect(t.history.keptOutputs(doc.id, 'k259')).toBeNull()
  })
})

describe('the desk', () => {
  it('moves nothing under a run; a preview saves nothing', async () => {
    await t.desk.createBranch(t.sess, 'x')
    t.busy.on = true
    await expect(t.desk.switchBranch(t.sess, 'main')).rejects.toThrow('running')
    await expect(t.desk.setAside(t.sess, '')).rejects.toThrow('running')
    t.busy.on = false
    t.sess.store.updateCellSource('a', 'typed', 'user')
    await expect(t.desk.previewMerge(t.sess, 'main', {})).rejects.toThrow('not committed')
    // Only a look: the typing stays unsaved, in this notebook and any other
    expect(t.sess.store.getDocument().dirty).toBe(true)
  })
})

describe('typing while git works', () => {
  it('is never overwritten, and nothing is half done', async () => {
    t.sess.store.updateCellSource('a', 'first', 'user')
    const aside = t.desk.setAside(t.sess, 'x')
    setTimeout(() => t.sess.store.updateCellSource('b', 'typed meanwhile', 'user'), 60)
    await expect(aside).rejects.toThrow('changed meanwhile')
    expect(now()).toEqual(['a=first', 'b=typed meanwhile'])
    expect(await t.desk.asides(t.sess)).toEqual([])
    await t.desk.setAside(t.sess, 'x')
    const [s] = await t.desk.asides(t.sess)
    const back = t.desk.bringBack(t.sess, s.hash, {})
    setTimeout(() => t.sess.store.updateCellSource('b', 'again', 'user'), 15)
    await expect(back).rejects.toThrow('changed meanwhile')
    expect(t.sess.store.getCell('b')!.source).toBe('again')
    expect(await t.desk.asides(t.sess)).toHaveLength(1)
  })
  it('a tab closed meanwhile writes nothing more', async () => {
    const { store } = t.sess
    const stamp = store.stamp()
    let told = 0
    store.on('change', () => told++)
    t.sessions.closeSession(t.sess.sessionId)
    expect(store.stamp()).not.toBe(stamp)
    store.updateCellSource('a', 'late', 'user')
    expect(told).toBe(0)
    await expect(store.saveFile(nb())).rejects.toThrow('closed')
  })
  it('a rename meanwhile does not bring the old file back', async () => {
    t.sess.store.updateCellSource('a', 'first', 'user')
    const real = t.sess.store.stamp()
    t.sess.store.relocate(join(dir, 'renamed.ipynb'))
    expect(t.sess.store.stamp()).not.toBe(real)
  })
  it('a run in progress keeps its cells', async () => {
    t.busy.on = true
    await expect(t.desk.take(t.sess)).rejects.toThrow('running')
    await expect(t.desk.restore(t.sess, sh('rev-parse', 'HEAD'))).rejects.toThrow('running')
  })
})

describe('a deleted cell', () => {
  it('comes back with its tags and pictures too', () => {
    const doc = t.sess.store.getDocument()
    t.sess.store.replaceCells([...doc.cells, { id: 'm', cell_type: 'markdown', source: 'x', metadata: { tags: ['q'] }, execution_count: null, outputs: [], extra: { attachments: { p: { 'image/png': 'A' } } } }])
    t.sess.store.deleteCell('m')
    t.history.recover(t.sess, 'm')
    expect(t.sess.store.getCell('m')).toMatchObject({ metadata: { tags: ['q'] }, extra: { attachments: { p: { 'image/png': 'A' } } } })
  })
})

describe('git for agents', () => {
  const start = async (mode: 'edit' | 'read') => {
    const server = new TundraMcpServer(t.sessions, {} as never, {} as never, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, arctic, t.desk)
    await server.start()
    const c = new Client({ name: 't', version: '1' })
    await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor(mode)!)))
    return {
      c,
      call: async (name: string, args = {}) => {
        const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
        let json = {} as Record<string, never>
        try { json = JSON.parse(r.content[0].text) } catch { /* words */ }
        return { err: Boolean(r.isError), text: r.content[0].text, json: json as never as { branch: string; changes: unknown[]; branches: Array<{ name: string }>; versions: Array<{ message: string; hash: string }>; conflicts: Array<{ file: string; cells: Array<{ cellId: string }> }>; head: string; other: string; setAside: Array<{ hash: string }> } }
      },
      end: async () => { await c.close(); await server.stop() }
    }
  }
  it('reads, branches, commits, merges by cell and sets aside', async () => {
    const a = await start('edit')
    expect((await a.call('tundra_git_status')).json).toMatchObject({ branch: 'main', changes: [], branches: [{ name: 'main' }], versions: [{ message: 'start' }] })
    expect((await a.call('tundra_git_branch', { action: 'create', name: 'side' })).err).toBe(false)
    t.sess.store.updateCellSource('a', 'side', 'user')
    expect((await a.call('tundra_git_commit', { message: 'on side' })).err).toBe(false)
    expect((await a.call('tundra_git_branch', { action: 'switch', name: 'main' })).err).toBe(false)
    t.sess.store.updateCellSource('a', 'main', 'user')
    await a.call('tundra_git_commit', { message: 'on main' })
    const p = await a.call('tundra_git_merge', { name: 'side' })
    expect(p.json.conflicts).toMatchObject([{ file: 'n.nb.py', cells: [{ cellId: 'a' }] }])
    expect(sh('log', '-1', '--format=%s')).toBe('on main')
    expect((await a.call('tundra_git_merge', { name: 'side', apply: true, head: p.json.head, other: p.json.other })).err).toBe(true)
    const done = await a.call('tundra_git_merge', { name: 'side', apply: true, head: p.json.head, other: p.json.other, choices: [{ file: 'n.nb.py', cellId: 'a', pick: 'text', text: 'both' }] })
    expect(done.err, done.text).toBe(false)
    expect(now()[0]).toBe('a=both')
    t.sess.store.updateCellSource('b', 'later', 'user')
    expect((await a.call('tundra_git_set_aside', { message: 'wip' })).err).toBe(false)
    expect(now()[1]).toBe('b=2')
    const aside = (await a.call('tundra_git_status')).json.setAside[0]
    expect((await a.call('tundra_git_bring_back', { hash: aside.hash })).err).toBe(false)
    expect(now()[1]).toBe('b=later')
    expect((await a.call('tundra_git_show', { hash: (await a.call('tundra_git_status')).json.versions.at(-1)!.hash })).text).toContain('added')
    await a.end()
  })
  it('cannot delete, discard or restore, and Ask mode only reads', async () => {
    const a = await start('edit')
    const all = (await a.c.listTools()).tools
    const names = all.map((x) => x.name).filter((n) => n.startsWith('tundra_git'))
    expect(names.sort()).toEqual(['tundra_git_branch', 'tundra_git_bring_back', 'tundra_git_commit', 'tundra_git_merge', 'tundra_git_set_aside', 'tundra_git_show', 'tundra_git_status'])
    expect((await a.call('tundra_git_branch', { action: 'delete', name: 'main' })).err).toBe(true)
    await a.end()
    const r = await start('read')
    expect((await r.c.listTools()).tools.map((x) => x.name).filter((n) => n.startsWith('tundra_git')).sort()).toEqual(['tundra_git_show', 'tundra_git_status'])
    await r.end()
    expect(phrase({ name: 'tundra_git_merge', input: '{}' }).action).toBe('nbGit')
  })
})
