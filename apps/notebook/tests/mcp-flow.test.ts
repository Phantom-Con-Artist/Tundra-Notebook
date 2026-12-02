import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { DisciplineSnapshot } from '@shared/discipline'
import { buildFlow, flowMermaid, flowOutline } from '@shared/flow'
import { TundraMcpServer } from '../src/main/mcpServer'
import { forFlow, type Shot, type ShotRequest } from '../src/main/services/notebook-shot'
import { SessionManager } from '../src/main/services/session-manager'
import { phrase } from '../src/renderer/src/lib/worklog'
vi.mock('electron', () => ({ BrowserWindow: class {} }))

const sessions = new SessionManager({ autosaveDelayMs: 0 })
const sess = sessions.getActiveSession()
const code = (id: string, source: string) => ({ id, cell_type: 'code' as const, source, metadata: { secret: 1 }, execution_count: 1, outputs: [{ output_type: 'stream' as const, name: 'stdout' as const, text: 'SECRET' }] })
const md = (id: string, source: string) => ({ id, cell_type: 'markdown' as const, source, metadata: {}, execution_count: null, outputs: [] })
const snapshot = (): DisciplineSnapshot => ({
  sessionId: sess.sessionId, notebookId: 'n', checksAvailable: true, historyAvailable: true,
  states: { b: { cellId: 'b', state: 'fresh', sourceKey: '', marks: [] }, c: { cellId: 'c', state: 'stale', sourceKey: '', marks: [] }, o: { cellId: 'o', state: 'fresh', sourceKey: '', marks: [] } },
  sequence: {
    missing: {}, opaque: [], order: ['a', 'b', 'c', 'z', 'o'],
    cells: { a: { role: 'setup', imports: ['pd'], makes: [] }, b: { role: 'load', imports: [], makes: ['df'] }, c: { role: 'show', imports: [], makes: [] }, z: { role: 'work', imports: [], makes: [] }, o: { role: 'show', imports: [], makes: [] } },
    links: [{ from: 'a', to: 'b', names: ['pd'], certain: true, status: 'ran' }, { from: 'b', to: 'c', names: ['df'], certain: true, status: 'old' }, { from: 'b', to: 'o', names: ['df'], certain: true, status: 'old' }]
  }
})
const asked: ShotRequest[] = []
const shooter = async (r: ShotRequest): Promise<Shot> => {
  asked.push(r)
  return { pages: [{ png: Buffer.from('png'), ids: ['Load', 'Plot'] }], next: null, cut: null, scripted: [], late: false }
}
const server = new TundraMcpServer(sessions, {} as never, {} as never, undefined, undefined, undefined, undefined, undefined, undefined, async () => snapshot(), shooter as never)
let c: Client
const call = async (name: string, args = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ type: string; text: string }> }
  return { err: Boolean(r.isError), text: r.content[0].text, types: r.content.map((x) => x.type) }
}
beforeAll(async () => {
  sess.store.replaceCells([md('h', '# Load\nwords'), code('a', 'import pandas as pd'), code('b', 'df = pd.read_csv("x")'), md('p', '## Plot "it" [now]'), code('c', 'df.plot()'), code('z', '1'), code('o', 'df')])
  await server.start()
  c = new Client({ name: 't', version: '1' })
  await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor('read')!)))
})
afterAll(async () => {
  await c.close()
  await server.stop()
  sessions.disposeAll()
})

describe('the flow, for agents', () => {
  it('in words says what each cell does, its state, and what passes where', async () => {
    const { text } = await call('tundra_read_flow')
    expect(text).toContain('## Load')
    expect(text).toContain('cell 3 (Loads, fresh): df')
    expect(text).toContain('cell 5 (Shows, stale): df.plot() | takes df from cell 3, which ran again later')
    expect(text).toContain('cell 7 (Shows, old input)')
    expect(text).toMatch(/on their own: cell 2 \(Sets up.*\)/i)
    expect(text).toContain('1 link that only carries imports is left out')
    expect(text).not.toContain('SECRET')
  })
  it('of one cell is only what it needs and feeds', async () => {
    const { text } = await call('tundra_read_flow', { index: 2 })
    expect(text).toContain('cell 5')
    expect(text).not.toContain('cell 6')
    expect((await call('tundra_read_flow', { index: 40 })).err).toBe(true)
    const none = await call('tundra_read_flow', { index: 0 })
    expect([none.err, none.text.includes('text cell')]).toEqual([true, true])
  })
  it('as Mermaid is valid whatever the labels hold', async () => {
    const { text } = await call('tundra_read_flow', { format: 'mermaid' })
    expect(text.split('\n')[0]).toBe('flowchart TD')
    expect(text).toContain('subgraph s1["Plot #quot;it#quot; #91;now#93;"]')
    expect(text).toContain('c3 -. "df" .-> c5')
    const nasty = buildFlow([{ id: 'x"]', type: 'code', source: '# a"] --> b{<br>}|`\ny = 1' }, { id: 'end', type: 'code', source: 'y' }], { links: [{ from: 'x"]', to: 'end', names: ['y'], certain: true, status: 'planned' }], missing: {}, opaque: [] })
    const out = flowMermaid(nasty, {})
    for (const line of out.split('\n').slice(1)) expect(line.replace(/"[^"]*"/g, '')).toMatch(/^[\s\w\-.>[\]]*$/)
    expect(flowOutline(nasty, {}, new Set())).toContain('cell 1')
  })
  it('as a picture uses the panel, without any output', async () => {
    const r = await call('tundra_screenshot_flow', { index: 2, open: 'all', width: 900, theme: 'dark' })
    expect(r.types).toEqual(['text', 'image'])
    expect(JSON.parse(r.text).pictures[0].shows).toEqual(['Load', 'Plot'])
    expect(asked.at(-1)).toMatchObject({ flow: { open: 'all', width: 900, focus: 'b' }, theme: 'dark' })
    const sent = forFlow(asked.at(-1)!.doc)
    expect(JSON.stringify(sent)).not.toMatch(/SECRET|secret/)
    expect(sent.cells.map((x) => x.source)).toContain('df.plot()')
    expect((await call('tundra_screenshot_flow', { index: 40 })).err).toBe(true)
  })
  it('is read only and said in plain words', async () => {
    const tools = (await c.listTools()).tools.filter((t) => /flow/.test(t.name))
    expect(tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([['tundra_read_flow', true], ['tundra_screenshot_flow', true]])
    expect(phrase({ name: 'tundra_screenshot_flow', input: '{}' }).action).toBe('nbPicture')
    expect(phrase({ name: 'tundra_read_flow', input: '{}' }).action).toBe('nbRead')
  })
})
