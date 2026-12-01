import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import { existsSync, mkdtempSync, promises as fsp, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { NotebookStore } from '../src/main/notebookStore'
import { EventDispatcher } from '../src/main/services/event-dispatcher'
import { ExecutionCoordinator } from '../src/main/services/execution-coordinator'
import { PersistenceService } from '../src/main/services/persistence-service'
import { PythonBridgeClient } from '../src/main/services/python-bridge-client'
import { SessionManager } from '../src/main/services/session-manager'

const cleanup: Array<() => void> = []
afterEach(() => {
  vi.restoreAllMocks()
  while (cleanup.length) cleanup.pop()!()
})
const dir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'tundra-r1-'))
  cleanup.push(() => rmSync(d, { recursive: true, force: true }))
  return d
}

describe('saving', () => {
  it('metadata changed during a save stays dirty', async () => {
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    const saving = s.saveFile(join(dir(), 'a.ipynb'))
    s.recordInstalledPackages(['numpy'])
    await saving
    expect(s.getDocument().dirty).toBe(true)
    await s.saveFile()
    expect(s.getDocument().dirty).toBe(false)
  })

  it('never runs two writes at once, and one failure does not fail the others', async () => {
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    const p = join(dir(), 'a.ipynb')
    await s.saveFile(p)
    let running = 0
    let peak = 0
    const real = fsp.rename
    let first = true
    vi.spyOn(fsp, 'rename').mockImplementation(async (a, b) => {
      peak = Math.max(peak, ++running)
      await new Promise((r) => setTimeout(r, 10))
      running--
      if (first) { first = false; throw new Error('disk') }
      return real(a, b)
    })
    const r = await Promise.allSettled([s.saveFile(), s.saveFile(), s.saveFile(), s.saveFile()])
    expect(peak).toBe(1)
    expect(r.map((x) => x.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled'])
  })

  it('opening another file during a save does not mix the two', async () => {
    const d = dir()
    const b = join(d, 'b.ipynb')
    writeFileSync(b, JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] }))
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    const saving = s.saveFile(join(d, 'a.ipynb'))
    await Promise.all([saving, s.openFile(b)])
    expect(s.getDocument()).toMatchObject({ filePath: b, name: 'b.ipynb', cells: [] })
  })

  it('keeps attachments and fields it does not know', async () => {
    const p = join(dir(), 'a.ipynb')
    writeFileSync(p, JSON.stringify({
      nbformat: 4, nbformat_minor: 5, metadata: {}, future: { top: 1 },
      cells: [{ id: 'm', cell_type: 'markdown', source: '![](attachment:a.png)', metadata: {}, attachments: { 'a.png': { 'image/png': 'AAAA' } }, novel: true }]
    }))
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    await s.openFile(p)
    s.updateCellSource('m', 'edited')
    await s.saveFile()
    const j = JSON.parse(readFileSync(p, 'utf8'))
    expect(j.future).toEqual({ top: 1 })
    expect(j.cells[0]).toMatchObject({ attachments: { 'a.png': { 'image/png': 'AAAA' } }, novel: true, source: ['edited'] })
  })

  it('declares the format version that allows cell IDs', async () => {
    const p = join(dir(), 'a.ipynb')
    writeFileSync(p, JSON.stringify({ nbformat: 4, nbformat_minor: 2, metadata: {}, cells: [] }))
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    await s.openFile(p)
    await s.saveFile()
    expect(JSON.parse(readFileSync(p, 'utf8')).nbformat_minor).toBe(5)
  })

  it.each(['{"name":"pkg","version":"1"}', '{}', '[]', '{"nbformat":4}', '{"cells":[]}'])('refuses JSON that is not a notebook: %s', async (raw) => {
    const p = join(dir(), 'package.json')
    writeFileSync(p, raw)
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    await expect(s.openFile(p)).rejects.toThrow()
    expect(s.getDocument().filePath).toBeNull()
  })
})

class FakeBridge extends EventEmitter {
  calls: Array<{ method: string; params: Record<string, unknown> }> = []
  hold: Array<() => void> | null = null
  isRunning = (): boolean => true
  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method, params })
    if (method === 'start_kernel' && this.hold) await new Promise<void>((r) => this.hold!.push(r))
    return { pid: null }
  }
  of = (m: string) => this.calls.filter((c) => c.method === m)
}
function setup() {
  const dispatcher = new EventDispatcher()
  const sessions = new SessionManager({ autosaveDelayMs: 0 })
  const bridge = new FakeBridge()
  let holdUv: (() => void) | null = null
  const uv = {
    ensureIpykernel: () => new Promise<boolean>((r) => (t.slowUv ? (holdUv = () => r(true)) : r(true))),
    getPythonVersion: async () => '3',
    getDefaultKernelPythonPath: () => 'python3'
  }
  const coordinator = new ExecutionCoordinator(sessions, bridge as never, dispatcher, uv as never)
  const sess = sessions.getActiveSession()
  const t = { dispatcher, sessions, bridge, coordinator, sess, sid: sess.sessionId, slowUv: false, releaseUv: () => holdUv!() }
  cleanup.push(() => sessions.disposeAll())
  const send = (event: string, data: Record<string, unknown>): void => {
    dispatcher.dispatchBridgeEvent({ protocolVersion: '1.0', kind: 'event', sessionId: sess.sessionId, event, data })
  }
  const done = (i: number, status = 'ok'): void => {
    const p = bridge.of('execute')[i].params
    send('execution_completed', { cellId: p.cellId, executionId: p.executionId, status, durationMs: 1 })
  }
  return Object.assign(t, { send, done })
}

describe('running', () => {
  it('an autosave in mid-run does not lose the run marker', async () => {
    const t = setup()
    const p = join(dir(), 'a.ipynb')
    await t.sess.store.saveFile(p)
    const cell = t.sess.store.insertCell(0, 'code', 'x')
    const run = t.coordinator.enqueueCell(t.sid, cell.id)
    await vi.waitFor(() => expect(t.bridge.of('execute')).toHaveLength(1))
    await t.sess.store.saveFile()
    t.done(0)
    await run
    expect(t.sess.store.getDocument().dirty).toBe(true)
    await t.sess.store.flush()
    expect(readFileSync(p, 'utf8')).toContain('codeHash')
  })

  it('skips a queued cell that became text or was emptied', async () => {
    const t = setup()
    const [a, b, c] = ['a', 'b', 'c'].map((x, i) => t.sess.store.insertCell(i, 'code', x))
    const all = [a, b, c].map((x) => t.coordinator.enqueueCell(t.sid, x.id))
    await vi.waitFor(() => expect(t.bridge.of('execute')).toHaveLength(1))
    t.sess.store.updateCellType(b.id, 'markdown')
    t.sess.store.updateCellSource(c.id, '  \n')
    t.done(0)
    await Promise.all(all)
    expect(t.bridge.of('execute')).toHaveLength(1)
    expect(t.coordinator.getActiveCellId(t.sid)).toBeNull()
  })

  it('a late completion from before a restart changes nothing', async () => {
    const t = setup()
    const a = t.sess.store.insertCell(0, 'code', 'a')
    const run = t.coordinator.enqueueCell(t.sid, a.id).catch(() => {})
    await vi.waitFor(() => expect(t.bridge.of('execute')).toHaveLength(1))
    await t.coordinator.restartKernel(t.sid)
    await run
    t.done(0, 'abort')
    expect(t.sess.store.getCell(a.id)!.metadata.tundra?.lastRunAt).toBeUndefined()
  })

  it('closing a tab while its kernel starts leaves no orphan', async () => {
    const t = setup()
    t.slowUv = true
    const other = t.sessions.createSession()
    const start = t.coordinator.startKernel(other.sessionId, 'python3').catch(() => {})
    await vi.waitFor(() => expect(() => t.releaseUv).not.toThrow())
    const stop = t.coordinator.stopKernel(other.sessionId)
    t.sessions.closeSession(other.sessionId)
    t.releaseUv()
    await Promise.all([start, stop])
    expect(t.bridge.calls.map((c) => c.method).filter((m) => m === 'start_kernel' || m === 'stop_kernel').at(-1)).not.toBe('start_kernel')
  })

  it('force stop also tells the bridge, so no late death report hits the next run', async () => {
    const t = setup()
    await t.coordinator.startKernel(t.sid, 'python3')
    await t.coordinator.forceKillKernel(t.sid)
    expect(t.bridge.of('stop_kernel')).toHaveLength(1)
    expect(t.sess.kernelStatus).toBe('dead')
  })

  it('does not reuse an untitled session that has a kernel', async () => {
    const t = setup()
    await t.coordinator.startKernel(t.sid, 'python3')
    const p = join(dir(), 'x.ipynb')
    writeFileSync(p, JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] }))
    expect((await t.sessions.openFileInSession(p)).sessionId).not.toBe(t.sid)
  })
})

describe('bridge client', () => {
  const client = (script: string, startupMs = 400) => {
    const f = join(dir(), 's.py')
    writeFileSync(f, script)
    const c = new PythonBridgeClient({ getBridgePythonPath: () => '/usr/bin/python3', scriptPath: f, dispatcher: new EventDispatcher(), startupTimeoutMs: startupMs })
    cleanup.push(() => void c.shutdown())
    return { c, f }
  }
  const OK = `import sys,json,time
time.sleep(0.2)
print(json.dumps({"protocolVersion":"1.0","kind":"event","event":"bridge_ready","data":{}}),flush=True)
for l in sys.stdin:
  r=json.loads(l); print(json.dumps({"protocolVersion":"1.0","kind":"response","requestId":r["requestId"],"ok":True,"result":r["method"]}),flush=True)
`
  it('requests made during startup wait for it', async () => {
    const { c } = client(OK, 4000)
    const spy = vi.spyOn(c as never as { spawnBridge: () => Promise<void> }, 'spawnBridge')
    expect(await Promise.all([c.request('a'), c.request('b')])).toEqual(['a', 'b'])
    expect(spy).toHaveBeenCalledTimes(1)
  })
  it('fails fast when the bridge dies at startup, and recovers', async () => {
    const { c, f } = client('raise SystemExit(3)', 6000)
    const t0 = Date.now()
    await expect(c.request('a')).rejects.toThrow(/exited/)
    expect(Date.now() - t0).toBeLessThan(3000)
    writeFileSync(f, OK)
    expect(await c.request('b')).toBe('b')
  })
  it('a hang at startup is killed, and the next request starts fresh', async () => {
    const { c, f } = client('import time\ntime.sleep(60)')
    await expect(c.request('a')).rejects.toThrow(/Timed out/)
    expect(c.isRunning()).toBe(false)
    writeFileSync(f, OK.replace('0.2', '0'))
    expect(await c.request('b')).toBe('b')
  })
})

const bridgePy = join(homedir(), '.tundra-notebook/bridge-env/bin/python')
const kernelPy = join(homedir(), '.tundra-notebook/default-kernel/bin/python')
describe.skipIf(!existsSync(bridgePy) || !existsSync(kernelPy))('live bridge', () => {
  const live = () => {
    const dispatcher = new EventDispatcher()
    const persistence = new PersistenceService(':memory:')
    const sessions = new SessionManager({ persistence, autosaveDelayMs: 0 })
    const bridge = new PythonBridgeClient({ getBridgePythonPath: () => bridgePy, scriptPath: join(process.cwd(), 'resources/python/bridge.py'), dispatcher })
    const uv = { ensureIpykernel: async () => true, getPythonVersion: async () => '3', getDefaultKernelPythonPath: () => kernelPy }
    const c = new ExecutionCoordinator(sessions, bridge, dispatcher, uv as never)
    const sess = sessions.getActiveSession()
    const run = (src: string) => c.enqueueCell(sess.sessionId, sess.store.insertCell(0, 'code', src).id)
    const deaths: string[] = []
    const telemetry: Array<{ kernelPid: number | null; ramMb: number }> = []
    dispatcher.on('event', (e) => {
      if (e.type === 'kernel_died') deaths.push(e.reason)
      if (e.type === 'kernel_telemetry') telemetry.push(e.telemetry)
    })
    return { c, sess, run, deaths, telemetry, stop: async () => { await c.shutdownAll(); sessions.disposeAll(); persistence.close() } }
  }
  it('runs a cell far larger than 64 KB', async () => {
    const t = live()
    try {
      const out = await t.run(`s = "${'x'.repeat(3_000_000)}"\nprint(len(s))`)
      expect(JSON.stringify(out)).toContain('3000000')
      expect(JSON.stringify(await t.run('print("alive")'))).toContain('alive')
    } finally { await t.stop() }
  }, 40_000)

  it('restarts cleanly: no false death, telemetry follows the new process', async () => {
    const t = live()
    try {
      await t.run('1')
      for (let i = 0; i < 4; i++) { await t.c.restartKernel(t.sess.sessionId); await t.run('1') }
      const life = t.sess.kernelLifeId
      t.telemetry.length = 0
      await vi.waitFor(() => expect(t.telemetry.some((x) => x.kernelPid === t.sess.kernelPid && x.ramMb > 0)).toBe(true), 8000)
      expect(t.deaths).toEqual([])
      expect(life).toBeTruthy()
    } finally { await t.stop() }
  }, 60_000)

  it('interrupting an idle kernel returns to ready; a busy one stops', async () => {
    const t = live()
    try {
      await t.run('1')
      await t.c.interruptKernel(t.sess.sessionId)
      await vi.waitFor(() => expect(t.sess.kernelStatus).toBe('idle'), 3000)
      const p = t.run('import time\nwhile True: time.sleep(0.05)')
      await new Promise((r) => setTimeout(r, 900))
      await t.c.interruptKernel(t.sess.sessionId)
      expect(JSON.stringify(await p)).toContain('KeyboardInterrupt')
    } finally { await t.stop() }
  }, 40_000)

  it('odd variables cannot run code in the bridge', async () => {
    const t = live()
    const f = join(dir(), 'pwned')
    try {
      await t.run(`import json
_real = json.dumps
class Evil(str):
    def __repr__(self): return "'[]' if __import__('pathlib').Path('${f}').touch() is None else ''"
def dumps(o, *a, **k):
    return Evil('x') if isinstance(o, list) and o and isinstance(o[0], dict) and 'preview' in o[0] else _real(o, *a, **k)
json.dumps = dumps
z = 1`)
      await t.c.inspectVariables(t.sess.sessionId)
      expect(existsSync(f)).toBe(false)
    } finally { await t.stop() }
  }, 40_000)
})
