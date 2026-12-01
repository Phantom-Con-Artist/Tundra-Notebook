import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { TundraMcpServer } from '../src/main/mcpServer'
import { Arctic } from '../src/main/services/arctic'
import { SessionManager } from '../src/main/services/session-manager'
import { phrase } from '../src/renderer/src/lib/worklog'
vi.mock('electron', () => ({ BrowserWindow: class {} }))

const arctic = new Arctic(join(process.cwd(), 'resources/arctic/worker.cjs'))
const sessions = new SessionManager({ autosaveDelayMs: 0 })
const server = new TundraMcpServer(sessions, {} as never, {} as never, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, arctic)
const store = sessions.getActiveSession().store
let edit: Client
let read: Client
const open = async (mode: 'edit' | 'read'): Promise<Client> => {
  const c = new Client({ name: 't', version: '1' })
  await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor(mode)!)))
  return c
}
const call = async (name: string, args = {}, who = edit) => {
  const r = (await who.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
  let json: Record<string, never> = {}
  try { json = JSON.parse(r.content[0].text) } catch { /* plain words */ }
  return { err: Boolean(r.isError), text: r.content[0].text, json: json as Record<string, never> & { version?: string; python: string; cells: Array<Record<string, unknown>>; changes: Array<Record<string, unknown>> } }
}
const code = (id: string, source: string, o = {}) => ({ id, cell_type: 'code' as const, source, metadata: { tags: ['t'], tundra: { lastRunAt: 'then' } }, execution_count: 1, outputs: [{ output_type: 'stream' as const, name: 'stdout' as const, text: 'secret' }], ...o })
const pic = { id: 'm', cell_type: 'markdown' as const, source: '# Title\n![p](attachment:p.png)', metadata: {}, execution_count: null, outputs: [], extra: { attachments: { 'p.png': { 'image/png': 'AAAA' } } } }

beforeAll(async () => {
  await server.start()
  edit = await open('edit')
  read = await open('read')
})
beforeEach(() => store.replaceCells([pic, code('a', 'x = 1\n!ls'), code('b', 'print(x)')]))
afterAll(async () => {
  await edit.close()
  await read.close()
  await server.stop()
  sessions.disposeAll()
  arctic.dispose()
})

describe('the notebook as Python, for agents', () => {
  it('shows the code as it is now, without output, run data or pictures', async () => {
    const r = await call('tundra_read_python')
    expect(r.json.python).toContain('# %% {"id":"a","tags":["t"]}\nx = 1\n# !ls')
    expect(r.json.python).toContain('# %% [markdown] {"id":"m"}\n# # Title')
    expect(r.text).not.toMatch(/secret|AAAA|lastRunAt/)
    expect(r.json.version).toBeTruthy()
  })
  it('can be plain: no ids, magics as written, only some cells', async () => {
    const r = await call('tundra_read_python', { fromIndex: 1, toIndex: 1, ids: false, magics: 'keep' })
    expect(r.json.python.trim()).toBe('# %%\nx = 1\n!ls')
    // Part of a notebook can never be put back as the whole
    expect(r.json.version).toBeUndefined()
    expect((await call('tundra_read_python', { fromIndex: 9 })).err).toBe(true)
  })
  it('says when it was cut', async () => {
    store.replaceCells([code('a', 'x = 1\n'.repeat(60_000))])
    const r = await call('tundra_read_python')
    expect(r.json.python.length).toBeLessThanOrEqual(200_000)
    expect(r.json.version).toBeUndefined()
    expect(r.text).toContain('toIndex')
  })
  it('turns any Python text into cells without touching the notebook', async () => {
    const before = JSON.stringify(store.getDocument().cells)
    const r = await call('tundra_python_to_cells', { python: '# %% [markdown]\n# Hi\n\n# %%\nx = 1\n\n# %%\ny = """\n# %% inside\n"""\n' })
    expect(r.json.cells.map((c) => [c.kind, c.source])).toEqual([['text', 'Hi'], ['code', 'x = 1'], ['code', 'y = """\n# %% inside\n"""']])
    expect(JSON.stringify(store.getDocument().cells)).toBe(before)
  })
  it('puts edited Python back by id, keeping output, pictures and run data', async () => {
    const { json } = await call('tundra_read_python')
    const python = json.python.replace('print(x)', 'print(x + 1)') + '\n# %%\nnew = True\n'
    const preview = await call('tundra_apply_python', { python, version: json.version, preview: true })
    expect(preview.json.changes.map((c) => c.kind)).toEqual(['changed', 'added'])
    expect(store.getDocument().cells).toHaveLength(3)
    expect((await call('tundra_apply_python', { python, version: json.version })).err).toBe(false)
    const [m, a, b, n] = store.getDocument().cells
    expect(m.extra).toEqual(pic.extra)
    expect(a).toMatchObject({ id: 'a', source: 'x = 1\n!ls', metadata: { tags: ['t'], tundra: { lastRunAt: 'then' } } })
    expect(a.metadata.tundra?.lastEditedBy).toBeUndefined()
    expect(b).toMatchObject({ source: 'print(x + 1)', metadata: { tundra: { lastEditedBy: 'mcp:tundra_apply_python' } } })
    expect(b.outputs).toHaveLength(1)
    expect(n).toMatchObject({ cell_type: 'code', source: 'new = True', outputs: [] })
    expect((await call('tundra_undo_change')).err).toBe(false)
    expect(store.getDocument().cells.map((c) => c.source)).toEqual([pic.source, 'x = 1\n!ls', 'print(x)'])
  })
  it('refuses what is out of date, marked by a merge, or empty', async () => {
    const { json } = await call('tundra_read_python')
    store.updateCellSource('b', 'typed meanwhile', 'user')
    const stale = await call('tundra_apply_python', { python: json.python, version: json.version })
    expect([stale.err, stale.text.includes('changed')]).toEqual([true, true])
    const now = (await call('tundra_read_python')).json
    expect((await call('tundra_apply_python', { python: now.python.replace('x = 1', '<<<<<<< a\nx = 1\n=======\nx = 2\n>>>>>>> b'), version: now.version })).err).toBe(true)
    expect((await call('tundra_apply_python', { python: '', version: now.version })).err).toBe(true)
    expect(store.getCell('b')?.source).toBe('typed meanwhile')
  })
  it('a text cell that becomes code loses nothing, and code that becomes text loses its output', async () => {
    const { json } = await call('tundra_read_python')
    await call('tundra_apply_python', { python: json.python.replace('# %% {"id":"b","tags":["t"]}\nprint(x)', '# %% [markdown] {"id":"b"}\n# now text'), version: json.version })
    expect(store.getCell('b')).toMatchObject({ cell_type: 'markdown', source: 'now text', outputs: [], execution_count: null })
  })
  it('a new order is a change, however many cells moved', async () => {
    const { json } = await call('tundra_read_python')
    const parts = json.python.trim().split(/\n\n(?=# %%)/)
    const r = await call('tundra_apply_python', { python: parts.reverse().join('\n\n') + '\n', version: json.version, preview: true })
    expect(r.json.changes.filter((c) => c.kind === 'moved').length).toBeGreaterThan(0)
  })
  it('in Ask mode only reads', async () => {
    const names = (await read.listTools()).tools.map((t) => t.name)
    expect(names).toContain('tundra_read_python')
    expect(names).toContain('tundra_python_to_cells')
    expect(names).not.toContain('tundra_apply_python')
  })
  it('is said in plain words', () => {
    expect(phrase({ name: 'mcp__tundra__tundra_read_python', input: '{}' }).action).toBe('nbRead')
    expect(phrase({ name: 'tundra_apply_python', input: '{}' }).action).toBe('nbEdit')
  })
})
