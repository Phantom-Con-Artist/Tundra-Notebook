// Review 10: the MCP tools and working beside the person
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { EventEmitter } from 'events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { TundraMcpServer } from '../src/main/mcpServer'
import { SessionManager } from '../src/main/services/session-manager'
import type { AgentChange } from '../src/shared/agent'
import type { DisciplineSnapshot } from '../src/shared/discipline'

const sessions = new SessionManager({ autosaveDelayMs: 0 })
let snapshot: (id: string) => DisciplineSnapshot | null = () => null
const dropped: string[] = []
const coordinator = Object.assign(new EventEmitter(), {
  dropQueue: (sid: string) => (dropped.push(sid), 2),
  interruptKernel: async () => {},
  inspectVariables: async () => [],
  getQueuedCellIds: () => [],
  getActiveCellId: () => null
})
const server = new TundraMcpServer(sessions, coordinator as never, {} as never, (id) => snapshot(id))
const changes: AgentChange[] = []
server.on('change', (c) => changes.push(c))
let first: ReturnType<SessionManager['getActiveSession']>
let second: ReturnType<SessionManager['createSession']>

const connect = async (): Promise<Client> => {
  const c = new Client({ name: 't', version: '1' })
  await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor('edit')!)))
  return c
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
  return { error: r.isError ?? false, text: r.content[0].text }
}
const json = async (c: Client, name: string, args: Record<string, unknown> = {}) => JSON.parse((await call(c, name, args)).text)

beforeAll(async () => {
  await server.start()
  first = sessions.getActiveSession()
  second = sessions.createSession()
  sessions.setActiveSession(first.sessionId)
})
beforeEach(() => {
  sessions.setActiveSession(first.sessionId)
  first.store.replaceCells([
    { id: 'a', cell_type: 'code', source: 'x = 10', metadata: {}, execution_count: 2, outputs: [] },
    { id: 'b', cell_type: 'code', source: 'print(x)', metadata: {}, execution_count: 1, outputs: [{ output_type: 'stream', name: 'stdout', text: 'y'.repeat(30_000) }] }
  ])
  second.store.replaceCells([{ id: 'z', cell_type: 'code', source: 'other = 1', metadata: {}, execution_count: null, outputs: [] }])
  const fresh = (cellId: string) => ({ cellId, state: 'fresh' as const, sourceKey: '', marks: [] })
  snapshot = (id) =>
    id === first.sessionId
      ? { sessionId: id, notebookId: 'n', states: { a: fresh('a'), b: fresh('b') }, sequence: { order: ['a', 'b'], links: [{ from: 'a', to: 'b', names: ['x'], certain: true, status: 'old' }], missing: {}, opaque: [] }, checksAvailable: true, historyAvailable: true }
      : null
  changes.length = 0
})
afterAll(async () => {
  await server.stop()
  sessions.disposeAll()
})

describe('the notebook an agent works in', () => {
  it('a switch of tabs mid-work is said, and nothing lands in the other notebook', async () => {
    const c = await connect()
    await call(c, 'tundra_read_notebook')
    sessions.setActiveSession(second.sessionId)
    const r = await call(c, 'tundra_insert_cell', { source: 'oops = 1' })
    expect(r).toMatchObject({ error: true, text: expect.stringContaining('switched notebooks') })
    expect(second.store.getDocument().cells).toHaveLength(1)
    // Reading again moves it to the one in front
    await call(c, 'tundra_read_notebook')
    expect((await call(c, 'tundra_insert_cell', { source: 'ok = 1' })).error).toBe(false)
    expect(second.store.getDocument().cells).toHaveLength(2)
    await c.close()
  })
})

describe('the tools', () => {
  it('reads give the doubt the screen shows', async () => {
    const c = await connect()
    expect((await call(c, 'tundra_read_notebook')).text).toContain('doubt: OLD INPUT')
    expect((await json(c, 'tundra_list_cells')).find((x: { id: string }) => x.id === 'b').doubt).toMatch(/OLD INPUT/)
    const hit = (await json(c, 'tundra_search', { query: 'print' })).hits[0]
    expect(hit).toMatchObject({ cellId: 'b', version: expect.any(String), state: 'fresh', doubt: expect.stringMatching(/OLD INPUT/) })
    await c.close()
  })

  it('a huge output is shortened in tundra_read_cell, with where to read the rest', async () => {
    const c = await connect()
    const r = await json(c, 'tundra_read_cell', { cellId: 'b' })
    expect(r.outputsText.length).toBeLessThan(21_000)
    expect(r.outputsText).toContain('tundra_read_output')
    await c.close()
  })

  it('delete, type and move take a version and refuse a cell changed meanwhile', async () => {
    const c = await connect()
    const { version } = await json(c, 'tundra_read_cell', { cellId: 'a' })
    first.store.updateCellSource('a', 'x = 11  # the person typed', 'user')
    for (const [tool, extra] of [['tundra_delete_cell', {}], ['tundra_set_cell_type', { cellType: 'markdown' }], ['tundra_move_cell', { toIndex: 1 }]] as const) {
      expect((await call(c, tool, { cellId: 'a', version, ...extra })).text, tool).toMatch(/changed since you read it/)
    }
    expect(first.store.getCell('a')).toMatchObject({ source: 'x = 11  # the person typed', cell_type: 'code' })
    await c.close()
  })

  it('an insert past the end says where the cell really is', async () => {
    const c = await connect()
    expect(await json(c, 'tundra_insert_cell', { index: 10, source: 'z = 1' })).toMatchObject({ index: 2, cell: 3 })
    await c.close()
  })

  it('interrupt takes the queued cells off the queue', async () => {
    const c = await connect()
    expect((await call(c, 'tundra_interrupt')).text).toMatch(/2 queued cells were taken off/)
    expect(dropped).toContain(first.sessionId)
    await c.close()
  })

  it('variables of a kernel that is not there are an error, not an empty list', async () => {
    const c = await connect()
    expect(await call(c, 'tundra_inspect_variables')).toMatchObject({ error: true, text: expect.stringContaining('not started') })
    await c.close()
  })

  it("the person's typing during an agent's call is not the agent's change", async () => {
    const c = await connect()
    const slow = server as unknown as { checker: unknown }
    const was = slow.checker
    slow.checker = async () => {
      first.store.updateCellSource('b', 'print(x)  # person', 'user')
      return null
    }
    await call(c, 'tundra_edit_cell', { cellId: 'a', source: 'x = 12' })
    slow.checker = was
    const cells = changes.flatMap((ch) => ch.changes.map((x) => x.cellId))
    expect(cells).toEqual(['a'])
    await c.close()
  })
})

describe('placing by a cell, review 10', () => {
  it('insert and move next to a cell land right after the person added cells above', async () => {
    const c = await connect()
    await call(c, 'tundra_read_notebook')
    // The person adds two cells at the top meanwhile
    first.store.insertCell(0, 'code', 'p1 = 1', 'user')
    first.store.insertCell(0, 'code', 'p2 = 2', 'user')
    const ins = await json(c, 'tundra_insert_cell', { anchor: 'a', place: 'after', source: 'y = x * 2' })
    const ids = () => first.store.getDocument().cells.map((x) => x.id)
    expect(ids().indexOf(ins.id)).toBe(ids().indexOf('a') + 1)
    await call(c, 'tundra_move_cell', { cellId: 'b', anchor: 'a', place: 'before' })
    expect(ids().indexOf('b')).toBe(ids().indexOf('a') - 1)
    expect((await call(c, 'tundra_insert_cell', { anchor: 'gone', source: 'z' })).text).toMatch(/not in the notebook now/)
    expect((await call(c, 'tundra_move_cell', { cellId: 'a' })).text).toMatch(/Say where/)
    await c.close()
  })
})
