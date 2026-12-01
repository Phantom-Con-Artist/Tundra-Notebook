import { describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import { EventEmitter } from 'events'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { parseServer } from '@shared/remote'
import { shotPages } from '@shared/shot'
import { phrase } from '../src/renderer/src/lib/worklog'
import { TundraMcpServer } from '../src/main/mcpServer'
import { describeNotebook } from '../src/main/mcpServer'
import { ExecutionCoordinator } from '../src/main/services/execution-coordinator'
import { EventDispatcher } from '../src/main/services/event-dispatcher'
import { SessionManager } from '../src/main/services/session-manager'
import { forDrawing } from '../src/main/services/notebook-shot'
import type { Shot } from '../src/main/services/notebook-shot'
vi.mock('electron', () => ({ BrowserWindow: class {} }))

describe('the address of another machine', () => {
  it.each([
    ['https://kkb.jupyter-proxy.kaggle.net/k/1/key/proxy', { url: 'https://kkb.jupyter-proxy.kaggle.net/k/1/key/proxy', token: null, label: 'Kaggle' }],
    [' https://h.example:8888/lab?token=abc ', { url: 'https://h.example:8888', token: 'abc', label: 'h.example:8888' }],
    ['http://localhost:8888/tree/a/b?token=x', { url: 'http://localhost:8888', token: 'x', label: 'localhost:8888' }],
    // On a hub the person's own name may be one of those words
    ['https://hub.example/user/lab/lab/tree/a.ipynb?token=t', { url: 'https://hub.example/user/lab', token: 't', label: 'hub.example' }],
    ['https://evilkaggle.net/x/', { url: 'https://evilkaggle.net/x', token: null, label: 'evilkaggle.net' }]
  ])('%s', (text, want) => expect(parseServer(text)).toEqual(want))
  it.each(['', 'hello', 'http://example.com:8888', 'ftp://a/b', 'javascript:alert(1)', 'file:///etc/passwd', 'https://u:p@h/', 'https://www.kaggle.com/code/me/nb', 'https://colab.research.google.com/drive/1'])('%j is refused with a reason', (text) =>
    expect((parseServer(text) as { problem: string }).problem).toMatch(/\.$/))
})

const python = join(homedir(), '.tundra-notebook/bridge-env/bin/python')
describe.skipIf(!existsSync(python))('a kernel on another machine', () => {
  it('survives drops, tells of ends, and never shows its key', () => {
    const r = spawnSync(python, ['tests/fixtures/remote_check.py', 'resources/python'], { encoding: 'utf8', timeout: 40_000 })
    expect(r.status, r.stderr).toBe(0)
    const o = JSON.parse(r.stdout.trim().split('\n').at(-1)!)
    expect(o.errors).toEqual([expect.stringContaining('sign-in'), expect.stringContaining('like a Jupyter server'), expect.stringContaining('refused'), expect.stringContaining('no such'), expect.stringContaining('could not be reached')])
    expect(o.redirected).toBe(0)
    expect(o.auth).toBe('token tok')
    expect(o.run).toEqual([['stream', 'one'], ['status', 'idle']])
    expect(o.after_drop).toEqual([['stream', 'two'], ['status', 'idle']])
    expect(o.same_session).toBe(true)
    expect(o.lost_run).toEqual([['error', 'ConnectionLost'], ['status', 'idle']])
    expect(o.lost_reply).toBe('error')
    expect(o.after_nonsense[0]).toEqual(['stream', 'four'])
    expect(o.not_yet).toBe(true)
    expect(o.lost_later).toEqual([['error', 'ConnectionLost'], ['status', 'idle']])
    expect(o.new_run_kept).toBe(true)
    expect(o.stopped).toEqual([['error', 'KeyboardInterrupt'], ['status', 'idle']])
    expect(o.after_restart).toEqual([['stream', 'nine'], ['status', 'idle']])
    expect(o.half).toEqual([[['stream', 'ten'], ['status', 'idle']], 'ok', true])
    expect(o.after_bad_write).toEqual([['stream', 'eleven'], ['status', 'idle']])
    expect(o.died).toEqual([['lost', expect.stringContaining('stopped by itself')]])
    expect(o.revived).toEqual([['stream', 'thirteen'], ['status', 'idle']])
    expect(o).toMatchObject({ not_sent: true, never_ran: true, survived: true })
    expect(o.asked_restart).toBe(true)
    expect(o.ended).toEqual([['lost', expect.stringContaining('has ended')]])
    expect(o).toMatchObject({ alive: false, deleted: 1, leak: false })
    expect(r.stderr).not.toContain('SECRETKEY')
  }, 45_000)
  it('memory is told of the right cell, and a restart ends every question', () => {
    const r = spawnSync(python, ['tests/fixtures/memory_check.py', 'resources/python'], { encoding: 'utf8', timeout: 20_000 })
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1)!)).toEqual({ late: { m1: null, m3: { ram: 30, vram: 0 } }, memory: [{ ram: 50, vram: 0 }, { ram: 10, vram: 0 }], ended: [[], { matches: [], cursorStart: 1, cursorEnd: 1 }] })
  }, 25_000)
  it('is not left running when the app quits while it is made', () => {
    const r = spawnSync(python, ['tests/fixtures/start_stop_check.py', 'resources/python'], { encoding: 'utf8', timeout: 20_000 })
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1)!)).toEqual({ deleted: ['k1'], failed: true })
  }, 25_000)
})

describe('running elsewhere', () => {
  const setup = (fail: string[] = []) => {
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const sess = sessions.getActiveSession()
    const asked: Array<{ method: string; params: Record<string, unknown>; timeoutMs?: number }> = []
    const bridge = Object.assign(new EventEmitter(), {
      isRunning: () => true,
      request: async (method: string, params: Record<string, unknown>, _id?: string, timeoutMs?: number) => {
        asked.push({ method, params, timeoutMs })
        if (fail.includes(method)) throw new Error('could not be reached')
        return { pid: null }
      }
    })
    const uv = { ensureIpykernel: async () => {}, getPythonVersion: async () => '3', getDefaultKernelPythonPath: () => 'py' }
    const c = new ExecutionCoordinator(sessions, bridge as never, new EventDispatcher(), uv as never)
    return { sessions, sess, c, asked, fail }
  }
  const server = { url: 'https://h/KEY', token: null, label: 'Kaggle' }
  it('a wrong address costs nothing', async () => {
    const t = setup(['check_server'])
    t.sessions.updateKernelState(t.sess.sessionId, { kernelStatus: 'idle', kernelLifeId: 'L' })
    await expect(t.c.startRemote(t.sess.sessionId, server)).rejects.toThrow()
    expect(t.sess).toMatchObject({ kernelStatus: 'idle', remote: null, kernelLifeId: 'L' })
    expect(t.asked.map((a) => a.method)).toEqual(['check_server'])
    t.sessions.disposeAll()
  })
  it('never runs here what was meant for there, until asked', async () => {
    const t = setup()
    t.sess.store.replaceCells([{ id: 'a', cell_type: 'code', source: 'x', metadata: {}, execution_count: null, outputs: [] }])
    await t.c.startRemote(t.sess.sessionId, server)
    expect(t.sess.remote).toBe('Kaggle')
    // Longer than the 90 s and 60 s the bridge allows, or a kernel is left running there
    expect(t.asked.at(-1)!.timeoutMs).toBeGreaterThan(152_000)
    await t.c.restartKernel(t.sess.sessionId)
    expect(t.asked.at(-1)!).toMatchObject({ method: 'restart_kernel', timeoutMs: t.asked.at(-2)!.timeoutMs })
    t.sessions.updateKernelState(t.sess.sessionId, { kernelStatus: 'dead' })
    t.fail.push('start_kernel')
    await expect(t.c.enqueueCell(t.sess.sessionId, 'a')).rejects.toThrow('could not be reached')
    expect(t.asked.filter((a) => a.method === 'start_kernel').every((a) => a.params.remote)).toBe(true)
    t.fail.length = 0
    await t.c.startKernel(t.sess.sessionId, 'py')
    expect(t.sess.remote).toBeNull()
    expect(t.asked.at(-1)!.params.remote).toBeUndefined()
    expect(JSON.stringify([t.sess.store.getDocument(), t.sessions.listSummaries(), describeNotebook(t.sess, null)])).not.toContain('KEY')
    t.sessions.disposeAll()
  })
})

describe('choosing a machine', () => {
  it('the last one chosen wins, and its address goes with its notebook', async () => {
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const id = sessions.getActiveSession().sessionId
    const slow: Array<() => void> = []
    const started: string[] = []
    const bridge = Object.assign(new EventEmitter(), {
      isRunning: () => true,
      request: async (method: string, params: { remote?: { label: string } }) => {
        if (method === 'check_server' && params.remote!.label === 'A') await new Promise<void>((r) => slow.push(r))
        if (method === 'start_kernel') started.push(params.remote!.label)
        return { pid: null }
      }
    })
    const c = new ExecutionCoordinator(sessions, bridge as never, new EventDispatcher(), {} as never)
    const a = c.startRemote(id, { url: 'https://a/KEY', token: null, label: 'A' })
    await c.startRemote(id, { url: 'https://b/KEY', token: null, label: 'B' })
    slow[0]()
    await expect(a).rejects.toThrow('Another kernel')
    expect(started).toEqual(['B'])
    sessions.closeSession(id)
    expect([...(c as unknown as { servers: Map<string, unknown> }).servers.keys()]).toEqual([])
    sessions.disposeAll()
  })
})

describe('what is sent to be drawn', () => {
  const cell = (id: string, size: number) => ({ id, cell_type: 'code' as const, source: 'x', metadata: { m: 1 }, execution_count: 1, outputs: [{ output_type: 'stream' as const, name: 'stdout' as const, text: 'a'.repeat(size) }] })
  it('is never more than can be drawn', () => {
    const doc = { cells: [cell('a', 10), cell('b', 41_000_000), cell('c', 10)] } as never
    const one = forDrawing(doc, ['b', 'c'], 5)
    expect(one.ids).toEqual(['b'])
    expect(JSON.stringify(one.doc).length).toBeLessThan(5000)
    expect(JSON.stringify(one.doc)).toContain('too large to draw')
    expect(one.doc.cells.map((c) => [c.id, c.source])).toEqual([['a', ''], ['b', 'x'], ['c', '']])
    expect(forDrawing(doc, ['a', 'gone', 'c'], 5).ids).toEqual(['a', 'c'])
  })
})

describe('pages of a picture', () => {
  const box = (id: string, top: number, bottom: number) => ({ id, top, bottom })
  it('break between cells', () => {
    const r = shotPages([box('a', 0, 400), box('b', 400, 900), box('c', 900, 1300)], 1000, 3)
    expect(r.pages.map((p) => p.ids)).toEqual([['a', 'b'], ['c']])
    expect(r).toMatchObject({ next: null, cut: null })
  })
  it('split only what is too tall, and what does not fit waits', () => {
    expect(shotPages([box('a', 0, 100), box('b', 100, 2300), box('c', 2300, 2400)], 1000, 3)).toMatchObject({ next: 'b', cut: null })
    const r = shotPages([box('b', 0, 2300), box('c', 2300, 2400)], 1000, 5)
    expect(r.pages.map((p) => [p.top, p.height])).toEqual([[0, 1000], [1000, 1000], [2000, 300], [2300, 100]])
    expect(shotPages([box('b', 0, 9000), box('c', 9000, 9100)], 1000, 2)).toMatchObject({ cut: 'b', next: 'c' })
  })
  it('always goes forward', () => {
    for (let k = 0; k < 300; k++) {
      let top = 0
      const boxes = Array.from({ length: 12 }, (_, i) => { const b = box(String(i), top, top + Math.floor(Math.random() * 2600)); top = b.bottom; return b })
      let from = 0
      const seen: string[] = []
      for (let call = 0; call < 40 && from < boxes.length; call++) {
        const r = shotPages(boxes.slice(from), 1000, 2)
        expect(r.pages.length).toBeLessThanOrEqual(2)
        seen.push(...r.pages.flatMap((p) => p.ids))
        const next = r.next === null ? boxes.length : boxes.findIndex((b) => b.id === r.next)
        expect(next).toBeGreaterThan(from)
        from = next
      }
      expect([...new Set(seen)]).toEqual(boxes.map((b) => b.id))
    }
  })
})

describe('pictures for agents', () => {
  it('are asked for whole, part by part, and from one moment', async () => {
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const store = sessions.getActiveSession().store
    store.replaceCells([
      { id: 't', cell_type: 'markdown', source: '# T', metadata: {}, execution_count: null, outputs: [] },
      { id: 'c', cell_type: 'code', source: 'x', metadata: {}, execution_count: null, outputs: [] }
    ])
    const asked: Array<{ ids: string[]; part: string; theme?: string }> = []
    const shooter = async (r: { ids: string[]; part: string; theme?: string }): Promise<Shot> => {
      asked.push(r)
      if (r.theme === 'dark') throw new Error('Drawing took too long.')
      return { pages: [{ png: Buffer.from('png'), ids: r.ids }], next: 'c', cut: 't', scripted: ['c'], late: false }
    }
    const server = new TundraMcpServer(sessions, {} as never, {} as never, undefined, undefined, undefined, undefined, undefined, undefined, undefined, shooter)
    await server.start()
    const ask = new Client({ name: 't', version: '1' })
    await ask.connect(new StreamableHTTPClientTransport(new URL(server.urlFor('read')!)))
    const call = async (name: string, args = {}) => (await ask.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ type: string; text: string }> }
    const all = await call('tundra_screenshot_notebook')
    expect(all.content.map((c) => c.type)).toEqual(['text', 'image'])
    expect(JSON.parse(all.content[0].text)).toMatchObject({ pictures: [{ shows: ['cell 1', 'cell 2'], attached: true }], next: 'fromIndex: 1', notes: [expect.stringContaining('cell 1 is taller'), expect.stringContaining('cell 2')] })
    expect((await call('tundra_screenshot_cell', { cellId: 'c', part: 'output' })).content[0].text).toContain('no output')
    expect((await call('tundra_screenshot_cell', { cellId: 't', part: 'output' })).isError).toBe(true)
    expect((await call('tundra_screenshot_cell', { cellId: 'c', theme: 'dark' })).content[0].text).toContain('too long')
    expect((await call('tundra_screenshot_notebook', { fromIndex: 9 })).isError).toBe(true)
    expect(asked).toHaveLength(2)
    await ask.close()
    await server.stop()
    sessions.disposeAll()
  })
  it('are said in plain words', () => {
    expect(phrase({ name: 'mcp__tundra__tundra_screenshot_cell', input: '{"index":2}' })).toMatchObject({ action: 'nbPicture', object: 'cell 3' })
    expect(phrase({ name: 'tundra_screenshot_notebook', input: '{"fromIndex":5}' }).object).toBe('the notebook')
  })
})
