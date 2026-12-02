import { describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import { EventEmitter } from 'events'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { fileSize, kernelName, parseServer } from '@shared/remote'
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
  it('a joined kernel is never said to be watched: others change its names unseen', () => {
    const r = spawnSync(python, ['tests/fixtures/watch_join_check.py', 'resources/python'], { encoding: 'utf8', timeout: 20_000 })
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout.trim())).toEqual({ own: [true, true], joined: [false, false] })
  })
  it('joins a kernel that runs there, leaves it running, and asks it about packages and files', () => {
    const r = spawnSync(python, ['tests/fixtures/remote_join_check.py', 'resources/python'], { encoding: 'utf8', timeout: 40_000 })
    expect(r.status, r.stderr).toBe(0)
    const o = JSON.parse(r.stdout.trim().split('\n').at(-1)!)
    // Python kernels only, named by their notebook
    expect(o.kernels).toEqual([
      { id: 'k1', notebook: '__notebook_source__.ipynb', state: 'idle', connections: 1, lastActivity: '2026-12-02T06:31:19Z' },
      { id: 'k3', notebook: null, state: 'busy', connections: 0, lastActivity: null }
    ])
    expect(o.joined).toEqual({ posted: 0, deleted: 0, id: null })
    expect(o.restarted_there).toMatch(/restarted or stopped/)
    expect(o.gone).toMatch(/no such/)
    expect(o.checked_gone).toMatch(/no such/)
    expect(o.odd_id).toMatch(/no such/)
    expect(o.same_packages).toBe(true)
    expect([o.local, o.missing]).toEqual([['helper'], ['nothing_like_this']])
    expect(o.files).toEqual({ same_place: true, entries: [['Data', true, null], ['b.csv', false, 5], ['helper.py', false, 0]], home: true, parent: true })
    expect(o.inside).toBe(true)
    expect(o.missing_folder).toMatch(/\.$/)
    expect(o.pip_refused).toMatchObject({ ok: false, output: expect.stringMatching(/not a package name/i) })
    expect(o.no_pip).toMatchObject({ ok: false, output: expect.stringMatching(/no pip/i) })
    expect(o.pip_nul).toMatchObject({ ok: false, output: expect.stringMatching(/not a package name/i) })
    // What an odd server says is checked, not trusted
    expect(o.odd_kernels).toEqual([{ id: 'k4', notebook: null, state: null, connections: null, lastActivity: null }])
    expect(o.odd_made).toMatch(/did not start a kernel/)
    expect(o.joined_busy_quickly).toBe(true)
    expect(o.nul_folder).toMatch(/\.$/)
    expect(o.deleted_cwd).toMatch(/\.$/)
    expect(o.crowd).toEqual([500, 2100])
    expect(o.with_broken).toBe(true)
    expect(o.leak).toBe(false)
  }, 45_000)
  it('asks a kernel only when it can answer, and keeps out what others run in a shared one', () => {
    const r = spawnSync(python, ['tests/fixtures/ask_rules_check.py', 'resources/python'], { encoding: 'utf8', timeout: 20_000 })
    expect(r.status, r.stderr).toBe(0)
    const o = JSON.parse(r.stdout.trim().split('\n').at(-1)!)
    expect(o.lost).toMatch(/has ended/)
    expect(o.during_pip).toMatch(/installing/i)
    expect(o.vars_during_pip).toEqual([])
    expect(o.pip).toEqual({ ok: true, output: 'done' })
    expect(o.bad_shape).toMatch(/could not answer/)
    expect(o.cleaned).toEqual({ packages: [{ name: 'a', version: '', summary: '', modules: ['m'], needs: [] }], local: [], missing: [] })
    expect(o.while_theirs).toMatch(/busy/i)
    expect(o.held_after_theirs).toBeNull()
    expect(o.after_theirs).toBe('/w')
    expect(o.their_events).toEqual([])
  }, 25_000)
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

describe('a kernel that already runs there', () => {
  it('is joined by its id, said to be joined, and forgotten on a move back', async () => {
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const sess = sessions.getActiveSession()
    const asked: Array<{ method: string; params: Record<string, unknown> }> = []
    const bridge = Object.assign(new EventEmitter(), {
      isRunning: () => true,
      request: async (method: string, params: Record<string, unknown>) => {
        asked.push({ method, params })
        return method === 'pip' ? { ok: true, output: '' } : { pid: null }
      }
    })
    const uv = { ensureIpykernel: async () => {}, getPythonVersion: async () => '3', getDefaultKernelPythonPath: () => 'py' }
    const c = new ExecutionCoordinator(sessions, bridge as never, new EventDispatcher(), uv as never)
    // Nothing of the other machine is asked while the notebook runs here
    await expect(c.remotePip(sess.sessionId, 'install', ['six'])).rejects.toThrow('this machine')
    await expect(c.remoteFiles(sess.sessionId, '')).rejects.toThrow('this machine')
    await c.startRemote(sess.sessionId, { url: 'https://h/KEY', token: null, label: 'Kaggle', join: 'k1' })
    // Still starting: the bridge waits for its first answer and would take this one
    expect(sess.kernelStatus).toBe('starting')
    await expect(c.remoteFiles(sess.sessionId, '')).rejects.toThrow('still starting')
    sessions.updateKernelState(sess.sessionId, { kernelStatus: 'idle' })
    expect(asked.find((a) => a.method === 'start_kernel')!.params.remote).toMatchObject({ join: 'k1' })
    expect(sessions.listSummaries()[0]).toMatchObject({ remote: 'Kaggle', joined: true })
    await c.remotePip(sess.sessionId, 'install', ['six'])
    expect(asked.at(-1)).toEqual({ method: 'pip', params: { action: 'install', names: ['six'] } })
    await c.startKernel(sess.sessionId, 'py')
    expect(sessions.listSummaries()[0]).toMatchObject({ remote: null, joined: false })
    sessions.disposeAll()
  })
  it('sizes files in the unit that suits them', () => {
    expect([0, 1, 1023, 1024, 1536, 20 * 1024 * 1024, 3.5 * 1024 ** 3].map(fileSize)).toEqual(['0 B', '1 B', '1023 B', '1.0 KB', '1.5 KB', '20 MB', '3.5 GB'])
  })
  it('is named so the person knows which', () => {
    const k = { id: 'k', state: 'idle', connections: 1, lastActivity: null }
    expect(kernelName({ ...k, notebook: '__notebook_source__.ipynb' }, 'Kaggle')).toBe("your Kaggle notebook's kernel")
    expect(kernelName({ ...k, notebook: 'train.ipynb' }, 'h')).toBe('the kernel of train.ipynb')
    expect(kernelName({ ...k, notebook: null }, 'h')).toBe('a kernel started there')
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

const kernelPython = join(homedir(), '.tundra-notebook/default-kernel/bin/python')
const jupyter = spawnSync('which', ['jupyter'], { encoding: 'utf8' }).stdout.trim()
const hasServer = !!jupyter && spawnSync(jupyter, ['server', '--version'], { encoding: 'utf8' }).status === 0
describe.skipIf(!existsSync(python) || !hasServer)('a kernel joined on a real Jupyter server, shared with another client', () => {
  it('is not said to be watched, reads their names, and is left running', () => {
    const r = spawnSync(python, ['tests/fixtures/joined_live_check.py', 'resources/python', jupyter], { encoding: 'utf8', timeout: 120_000 })
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1)!)).toEqual({
      watching: false,
      said: [false],
      reads_theirs: { text: 'from them\n', written: [[]] },
      ours: { text: '', written: [['x']] },
      // Their runs are never reported as a cell's here
      their_reports: [],
      sees_theirs: { text: '999\n', written: [[]] },
      still_there: true
    })
  }, 150_000)
})
describe.skipIf(!existsSync(python) || !existsSync(kernelPython))('what a run wrote, as the kernel saw it', () => {
  it('is told for every run, and the watching leaves nothing behind', () => {
    const r = spawnSync(python, ['tests/fixtures/watch_check.py', 'resources/python', kernelPython], { encoding: 'utf8', timeout: 90_000 })
    expect(r.status, r.stderr).toBe(0)
    const o = JSON.parse(r.stdout.trim().split('\n').at(-1)!)
    const said = (written: string[], deleted: string[] = [], failed = false) => expect.objectContaining({ written, deleted, failed })
    expect(o.watching).toBe(true)
    expect(o.write).toEqual(said(['x']))
    expect(o.alias).toEqual(said(['y']))
    // The same object again is not seen; the code says so instead
    expect(o.same_object).toEqual(said([]))
    expect(o.delete).toEqual(said([], ['x']))
    expect(o.exec).toEqual(said(['z']))
    expect(o.global).toEqual(said(['f', 'g']))
    expect(o.failed).toEqual(said(['a'], [], true))
    expect(o.quiet[0]).toEqual(said(['q']))
    expect(o.quiet[1].map((x: [string]) => x[0])).toEqual(['execution_output'])
    expect(o.bad).toEqual(said(['Bad', 'b']))
    expect(o.many).toEqual([5001, true])
    // A cell that runs another: one report, for the whole of it
    expect(o.nested).toEqual(said(['na', 'nb', 'nc']))
    // The person's private names are theirs; IPython's history is not
    expect(o.private).toEqual(said(['_cfg']))
    expect(o.history).toEqual(said([]))
    expect(o.late).toEqual([['execution_stream', o.late_cell, 'from bg\n']])
    expect(o.dunder).toEqual(said(['__version__']))
    expect(o.late_clear).toEqual(['execution_clear_output', 'execution_stream', 'execution_clear_output', 'execution_stream'])
    expect(o.forgotten).toEqual([])
    // Printed by a thread of cell A while cell B runs: A's, not B's
    expect(o.thread_while_other).toEqual({ b: ['B\n'], a: ['from A\n'] })
    expect(o.reset.written).toEqual([])
    expect(o.reset.deleted.length).toBeGreaterThan(5000)
    expect(o.after_reset).toEqual(said(['r']))
    expect(o.after_restart).toEqual(said(['k']))
    expect(o.names_left).toEqual([['execution_stream', '[]\n']])
  }, 100_000)
})
