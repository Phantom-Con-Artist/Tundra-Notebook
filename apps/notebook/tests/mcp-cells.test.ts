import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { AgentActivity } from '@shared/agent'
import { BRIEFING, READ_TOOLS } from '@shared/agent-briefing'
import { TundraMcpServer } from '../src/main/mcpServer'
import { SessionManager } from '../src/main/services/session-manager'

const sessions = new SessionManager({ autosaveDelayMs: 0 })
const server = new TundraMcpServer(sessions, {} as never, {} as never)
const store = () => sessions.getActiveSession().store
let edit: Client
let ask: Client
const activity: AgentActivity[] = []
const connect = async (mode: 'edit' | 'read' = 'edit'): Promise<Client> => {
  const c = new Client({ name: 't', version: '1' })
  await c.connect(new StreamableHTTPClientTransport(new URL(server.urlFor(mode)!)))
  return c
}
const call = async (c: Client, name: string, args = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
  return { error: r.isError ?? false, text: r.content[0].text }
}

beforeAll(async () => {
  await server.start()
  server.on('activity', (a) => activity.push(a))
  store().replaceCells([
    { id: 't', cell_type: 'markdown', source: '# Title\n\nWhy', metadata: {}, execution_count: null, outputs: [] },
    { id: 'c', cell_type: 'code', source: 'x = 1', metadata: {}, execution_count: 1, outputs: [{ output_type: 'stream', name: 'stdout', text: 'hi' }] }
  ])
  edit = await connect()
  ask = await connect('read')
})
afterAll(async () => {
  await edit.close()
  await ask.close()
  await server.stop()
  sessions.disposeAll()
})

describe('agents and both kinds of cell', () => {
  it('says which kind a cell is, by its number', async () => {
    expect(JSON.parse((await call(edit, 'tundra_read_cell', { cellId: 't' })).text)).toMatchObject({ cell: 1, kind: 'text', note: expect.stringContaining('cannot be run') })
    expect(JSON.parse((await call(edit, 'tundra_read_cell', { index: 1 })).text)).toMatchObject({ cell: 2, kind: 'code', state: 'not_run' })
    const all = (await call(edit, 'tundra_read_notebook')).text
    expect(all).toMatch(/Cell 1 \(index 0, cellId t, version \S+\) text/)
    expect(all).toMatch(/Cell 2 \(index 1, cellId c, version \S+\) code, not_run/)
  })
  it('edits text, adds text, and refuses to run it', async () => {
    await call(edit, 'tundra_edit_cell', { cellId: 't', source: '# New' })
    expect(store().getCell('t')).toMatchObject({ source: '# New', cell_type: 'markdown' })
    const id = JSON.parse((await call(edit, 'tundra_insert_cell', { cellType: 'markdown', source: 'Note' })).text).id
    expect(store().getCell(id)!.cell_type).toBe('markdown')
    expect(await call(edit, 'tundra_run_cell', { cellId: 't' })).toMatchObject({ error: true, text: expect.stringContaining('text cell') })
    await call(edit, 'tundra_delete_cell', { cellId: id })
  })
  it('changes the kind and keeps the source', async () => {
    await call(edit, 'tundra_set_cell_type', { cellId: 'c', cellType: 'markdown' })
    expect(store().getCell('c')).toMatchObject({ cell_type: 'markdown', source: 'x = 1', outputs: [] })
    await call(edit, 'tundra_set_cell_type', { cellId: 'c', cellType: 'code' })
    expect(store().getCell('c')!.cell_type).toBe('code')
  })
  it('moves a cell', async () => {
    await call(edit, 'tundra_move_cell', { cellId: 'c', toIndex: 0 })
    expect(store().getDocument().cells.map((c) => c.id)).toEqual(['c', 't'])
    await call(edit, 'tundra_move_cell', { cellId: 'c', toIndex: 99 })
    expect(store().getDocument().cells.map((c) => c.id)).toEqual(['t', 'c'])
  })
  it('announces every touch, and always lets go', () => {
    const starts = activity.filter((a) => a.phase === 'start').map((a) => a.id)
    const ends = new Set(activity.filter((a) => a.phase === 'end').map((a) => a.id))
    expect(starts.length).toBeGreaterThan(6)
    expect(starts.every((id) => ends.has(id))).toBe(true)
    expect(activity.some((a) => a.cellId === 't')).toBe(true)
  })
  it('ask mode offers nothing that changes the notebook, and both are briefed', async () => {
    const names = (await ask.listTools()).tools.map((t) => t.name).sort()
    expect(names).toEqual([...READ_TOOLS].sort())
    expect(ask.getInstructions()).toContain('Ask mode')
    expect(edit.getInstructions()).toBe(BRIEFING)
    expect((await call(ask, 'tundra_edit_cell', { cellId: 't', source: 'no' }).catch(() => ({ error: true }))).error).toBe(true)
    expect(store().getCell('t')!.source).toBe('# New')
  })
})

describe('who may connect', () => {
  it('refuses web pages and names that point here', async () => {
    const url = server.getStatus().url!
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    const http = await import('http')
    const ask = (headers: Record<string, string>): Promise<number> =>
      new Promise((done) => {
        const r = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
          res.resume()
          done(res.statusCode ?? 0)
        })
        r.end(body)
      })
    expect(await ask({ origin: 'https://evil.example' })).toBe(403)
    expect(await ask({ origin: 'null' })).toBe(403)
    expect(await ask({ host: 'evil.example' })).toBe(403)
  })
})

describe('the connection itself', () => {
  it('says it is alive during a long answer, and refuses a huge message', async () => {
    const slow = new TundraMcpServer(sessions, { inspectVariables: () => new Promise((r) => setTimeout(() => r([]), 300)) } as never, {} as never)
    slow.heartbeatMs = 40
    // A kernel that is there, so the slow answer is the kernel's
    sessions.getActiveSession().kernelStatus = 'idle'
    await slow.start()
    const url = slow.urlFor('edit')!
    const post = (body: string, sid?: string) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(sid ? { 'mcp-session-id': sid } : {}) }, body })
    const hello = await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }))
    await hello.text()
    const sid = hello.headers.get('mcp-session-id')!
    const body = await (await post(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tundra_inspect_variables', arguments: {} } }), sid)).text()
    expect(body).toMatch(/: working[\s\S]*"id":2/)
    expect((await post(`"${'x'.repeat(33 * 1024 * 1024)}"`).catch(() => null))?.status ?? 413).toBe(413)
    await slow.stop()
  })
})
