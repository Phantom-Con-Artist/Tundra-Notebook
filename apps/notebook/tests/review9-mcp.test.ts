// Review 9: agents read the same doubts the screen shows
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { TundraMcpServer } from '../src/main/mcpServer'
import { SessionManager } from '../src/main/services/session-manager'
import type { DisciplineSnapshot } from '../src/shared/discipline'

const sessions = new SessionManager({ autosaveDelayMs: 0 })
const st = (cellId: string) => ({ cellId, state: 'fresh' as const, sourceKey: '', marks: [] })
const snapshot = (): DisciplineSnapshot => ({
  sessionId: sessions.getActiveSessionId(),
  notebookId: 'n',
  states: { a: st('a'), b: st('b') },
  sequence: { order: ['a', 'b'], links: [{ from: 'a', to: 'b', names: ['x'], certain: true, status: 'old' }], missing: {}, opaque: [] },
  checksAvailable: true,
  historyAvailable: true
})
const server = new TundraMcpServer(sessions, {} as never, {} as never, () => snapshot())
let c: Client

beforeAll(async () => {
  await server.start()
  sessions.getActiveSession().store.replaceCells([
    { id: 'a', cell_type: 'code', source: 'x = 10', metadata: {}, execution_count: 2, outputs: [] },
    { id: 'b', cell_type: 'code', source: 'print(x)', metadata: {}, execution_count: 1, outputs: [{ output_type: 'stream', name: 'stdout', text: '1\n' }] }
  ])
  c = new Client({ name: 't', version: '1' })
  await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor('read')!)))
})
afterAll(async () => {
  await c.close()
  await server.stop()
  sessions.disposeAll()
})
const read = async (name: string, args: object) => JSON.parse(((await c.callTool({ name, arguments: args as Record<string, unknown> })) as { content: Array<{ text: string }> }).content[0].text)

it('an output whose input changed after it ran is not trustworthy, and says why', async () => {
  const out = await read('tundra_read_output', { cellId: 'b' })
  expect(out).toMatchObject({ state: 'fresh', trustworthy: false, doubt: expect.stringContaining('OLD INPUT') })
  expect(await read('tundra_read_cell', { cellId: 'b' })).toMatchObject({ doubt: expect.stringContaining('OLD INPUT') })
  expect((await read('tundra_read_output', { cellId: 'a' })).trustworthy).toBe(true)
})
