import { afterEach, describe, expect, it } from 'vitest'
import { EventEmitter } from 'events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { DisciplineSnapshot } from '@shared/discipline'
import type { CellOutput } from '@shared/types'
import { AgentRuns } from '../src/main/services/agent-run'
import { CodeAnalyzer } from '../src/main/services/code-analyzer'
import { chartText, clipText, forgetOutputs, htmlText, markFiles, readOutputs, settle, writtenFiles } from '../src/main/services/output-reader'
import { NOTHING_RAN } from '../src/main/services/execution-coordinator'
import { SessionManager } from '../src/main/services/session-manager'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const show = (data: Record<string, unknown>): CellOutput => ({ output_type: 'display_data', data } as CellOutput)
const print = (text: string, name: 'stdout' | 'stderr' = 'stdout'): CellOutput => ({ output_type: 'stream', name, text })
const fail: CellOutput = { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['\u001b[31mCell In[3], line 2\u001b[0m\n----> 2 boom()', 'ValueError: bad'] }
afterEach(() => forgetOutputs())

describe('every kind of output', () => {
  it('a plot is a picture, and a file', async () => {
    const r = await readOutputs([show({ 'image/png': PNG, 'text/plain': '<Figure size 640x480>' })], '')
    expect(r.images).toEqual([{ type: 'image', data: PNG, mimeType: 'image/png' }])
    expect(r.text).toContain('attached as image 1')
    expect(existsSync(r.files[0].path)).toBe(true)
  })
  it('an SVG is drawn, or given as text when it cannot be', async () => {
    const svg = show({ 'image/svg+xml': '<svg><circle r="4"/></svg>' })
    expect((await readOutputs([svg], '', { drawSvg: async () => Buffer.from(PNG, 'base64') })).images).toHaveLength(1)
    expect((await readOutputs([svg], '')).text).toContain('<circle')
    expect((await readOutputs([svg], '', { drawSvg: async () => { throw new Error('x') } })).text).toContain('SVG image')
  })
  it.each([
    ['a table', { 'text/html': '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>&lt;2&gt;</td></tr></table>', 'text/plain': 'a b' }, /a\tb\n1\t<2>/],
    ['HTML with no words for it', { 'text/html': '<p>Hi<script>x()</script></p>', 'text/plain': '<IPython.core.display.HTML object>' }, /^Hi/],
    ['markdown', { 'text/markdown': '**hi**', 'text/plain': 'x' }, /\*\*hi\*\*/],
    ['LaTeX', { 'text/latex': '$x^2$', 'text/plain': 'x' }, /x\^2/],
    ['JSON', { 'application/json': { a: [1] } }, /"a"/],
    ['plotly', { 'application/vnd.plotly.v1+json': { data: [{ type: 'bar', name: 'n', x: [1, 2], y: [3, 4] }], layout: { title: { text: 'T' } } }, 'text/html': '<div></div>' }, /Plotly chart "T", 1 traces[\s\S]*bar "n"; x 2 values/],
    ['vega', { 'application/vnd.vegalite.v5+json': { mark: 'bar', data: { values: [1] } } }, /Vega chart: \{"mark":"bar"\}/],
    ['audio', { 'audio/wav': Buffer.from('RIFF').toString('base64') }, /audio\/wav.*\.wav/],
    ['PDF', { 'application/pdf': Buffer.from('%PDF').toString('base64') }, /application\/pdf.*\.pdf/],
    ['plain values', { 'text/plain': '42' }, /^42$/],
    ['something new', { 'application/x-odd': { z: 1 } }, /application\/x-odd[\s\S]*"z":1/],
    ['nothing', {}, /^$/]
  ])('%s', async (_n, data, want) => expect((await readOutputs([show(data as Record<string, unknown>)], '')).text).toMatch(want))
  it('an image inside HTML is found', async () => expect((await readOutputs([show({ 'text/html': `<img src="data:image/png;base64,${PNG}">`, 'text/plain': '<IPython.core.display.HTML object>' })], '')).images).toHaveLength(1))
  it('an error has its name, line and code', async () => {
    const r = await readOutputs([print('before\n'), fail], 'a\n  boom()')
    expect(r.error).toEqual({ name: 'ValueError', message: 'bad', line: 2, code: 'boom()' })
    expect(r.text).not.toContain('\u001b')
  })
  it('a progress bar is its last state, and long text keeps both ends', async () => {
    expect(settle('0%\r50%\r100%\nok\r\n')).toBe('100%\nok\n')
    const c = clipText(`start${'x'.repeat(50_000)}end`)
    expect(c.text.startsWith('start') && c.text.endsWith('end') && c.cut > 40_000).toBe(true)
  })
  it('a picture too large to send is still a file', async () => {
    const r = await readOutputs([show({ 'image/png': Buffer.alloc(2_000_000, 1).toString('base64') })], '')
    expect(r.images).toEqual([])
    expect(r.text).toMatch(/KB, at .*\.png/)
    expect((await readOutputs([show({ 'image/png': Buffer.alloc(2_000_000, 1).toString('base64') })], '', { shrink: () => ({ data: Buffer.from('s'), mime: 'image/jpeg' }) })).images[0].mimeType).toBe('image/jpeg')
  })
  it('the same output is one file, and only what is sent gets drawn', async () => {
    let drawn = 0
    const svgs = Array.from({ length: 50 }, (_, i) => show({ 'image/svg+xml': `<svg><circle r="${i}"/></svg>` }))
    const media = { drawSvg: async () => { drawn++; return Buffer.from(PNG, 'base64') } }
    const a = await readOutputs(svgs, '', media)
    const b = await readOutputs(svgs, '', media)
    expect(drawn).toBe(8)
    expect(b.files.map((f) => f.path)).toEqual(a.files.map((f) => f.path))
    expect(new Set(a.files.map((f) => f.path)).size).toBe(51)
  })
  it('odd data does not throw', async () => {
    for (const d of [{ 'image/png': 5 }, { 'text/html': null }, { 'application/vnd.plotly.v1+json': 'not json' }, { 'application/vnd.plotly.v1+json': { data: [null, 3], layout: null } }, { 'image/svg+xml': ['<svg', '>'] }]) await expect(readOutputs([show(d as Record<string, unknown>)], '')).resolves.toBeTruthy()
    expect(chartText('vega', null)).toBeNull()
    expect(htmlText('<'.repeat(100_000)).length).toBeGreaterThan(0)
  })
})

describe('files a cell writes', () => {
  it('sees new and changed ones, with a look inside', async () => {
    const d = mkdtempSync(join(tmpdir(), 'tundra-w-'))
    writeFileSync(join(d, 'old.txt'), 'a')
    writeFileSync(join(d, 'n.ipynb'), '{}')
    const before = await markFiles(d)
    writeFileSync(join(d, 'old.txt'), 'changed')
    writeFileSync(join(d, 'out.csv'), 'a,b\n1,2\n')
    writeFileSync(join(d, 'fig.png'), Buffer.from(PNG, 'base64'))
    writeFileSync(join(d, 'n.ipynb'), '{"x":1}')
    const { files } = await writtenFiles(d, before)
    expect(files.map((f) => `${f.path} ${f.change}`).sort()).toEqual(['fig.png new', 'old.txt changed', 'out.csv new'])
    expect(files.find((f) => f.path === 'out.csv')!.preview).toContain('1,2')
    expect(files.find((f) => f.path === 'fig.png')!.image!.mimeType).toBe('image/png')
    rmSync(d, { recursive: true })
  })
})

describe('one answer for a run', () => {
  const setup = (outputs: CellOutput[], end: () => Promise<unknown>, snapshot: Partial<DisciplineSnapshot> = {}, prompt: () => string | null = () => null) => {
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const sess = sessions.getActiveSession()
    sess.store.replaceCells(['a', 'b', 'c'].map((id) => ({ id, cell_type: 'code' as const, source: `x = 1\n${id}()`, metadata: {}, execution_count: 1, outputs: id === 'a' ? outputs : [] })))
    let calls = 0
    // As the real one: a run starts, then ends
    const coordinator: EventEmitter & { enqueueCell: (sid: string, cid: string) => Promise<unknown> } = Object.assign(new EventEmitter(), {
      enqueueCell: async (sid: string, cid: string): Promise<unknown> => {
        calls++
        coordinator.emit('run_started', { sessionId: sid, cellId: cid, runId: `r${calls}`, code: sess.store.getCell(cid)?.source ?? '' })
        return end()
      }
    })
    const view = (): DisciplineSnapshot => ({ sessionId: '', notebookId: '', states: { a: { cellId: 'a', state: 'fresh', sourceKey: '', marks: [] } }, checksAvailable: true, historyAvailable: true, ...snapshot })
    const runs = new AgentRuns({ coordinator: coordinator as never, discipline: view, settled: async () => view(), waitingFor: prompt, media: {} })
    const go = async (wait = 2000) => {
      await runs.start(sess, 'a', 'mcp:t')
      return runs.report(sess, 'a', wait)
    }
    return { go, runs, sess, coordinator, calls: () => calls, close: () => sessions.disposeAll() }
  }
  const now = async (): Promise<void> => {}
  it('ok, with output', async () => {
    const t = setup([print('hi\n')], now)
    expect((await t.go()).report).toMatchObject({ status: 'ok', cell: 1, output: 'hi' })
    t.close()
  })
  it('says so when there was no output', async () => {
    const t = setup([], now)
    expect((await t.go()).report).toMatchObject({ status: 'ok', output: '(no output)' })
    t.close()
  })
  it('error, by line, though the run itself ended', async () => {
    const t = setup([fail], now)
    expect((await t.go()).report).toMatchObject({ status: 'error', error: { name: 'ValueError', line: 2, code: 'a()' }, next: expect.stringContaining('line 2') })
    t.close()
  })
  it('a long run answers early, is never started twice, and can be waited for', async () => {
    let end!: () => void
    const t = setup([print('part')], () => new Promise<void>((r) => (end = r)))
    expect((await t.go(60)).report).toMatchObject({ status: 'still_running', output: 'part', next: expect.stringContaining('tundra_wait') })
    expect((await t.go(30)).report.status).toBe('still_running')
    expect(t.calls()).toBe(1)
    end()
    expect((await t.runs.report(t.sess, 'a', 2000)).report.status).toBe('ok')
    t.close()
  })
  it('a cell that asks a question does not hang the agent', async () => {
    const t = setup([], () => new Promise(() => {}), {}, () => 'Name: ')
    const at = Date.now()
    expect((await t.go(20_000)).report).toMatchObject({ status: 'needs_input', next: expect.stringContaining('Name: ') })
    expect(Date.now() - at).toBeLessThan(3000)
    t.close()
  })
  it('skipped, stopped and deleted are told apart', async () => {
    const skipped = setup([], () => Promise.reject(new Error('Skipped because an earlier cell failed')))
    expect((await skipped.go()).report.status).toBe('skipped')
    skipped.close()
    const died = setup([], () => Promise.reject(new Error('Kernel died')))
    expect((await died.go()).report).toMatchObject({ status: 'stopped', next: expect.stringContaining('lost its variables') })
    died.close()
    const gone = setup([], now)
    await gone.runs.start(gone.sess, 'a', 'm')
    gone.sess.store.deleteCell('a')
    expect((await gone.runs.report(gone.sess, 'a', 500)).report.status).toBe('stopped')
    expect((await gone.runs.report(gone.sess, 'zzz', 10)).report.status).toBe('not_run')
    gone.close()
  })
  it('warns about inputs and names what is out of date', async () => {
    const st = (state: 'fresh' | 'not_run') => ({ cellId: '', state, sourceKey: '', marks: [] })
    const t = setup([print('1')], now, {
      states: { a: st('fresh'), b: st('fresh'), c: st('not_run') },
      sequence: { order: ['a', 'b', 'c'], links: [{ from: 'a', to: 'b', names: ['x'], certain: true, status: 'old' }, { from: 'c', to: 'a', names: ['q'], certain: true, status: 'planned' }], missing: { a: [{ name: 'z', definedBelow: null }] }, opaque: [] }
    })
    const r = (await t.go()).report
    expect(r.nowOutOfDate).toEqual(['cell 2'])
    expect(r.warnings!.join(' ')).toMatch(/used q from cell 3, which has not run[\s\S]*used z, which no cell above defines/)
    t.close()
  })
  it('names everything out of date down the chain, not only the next cell', async () => {
    const st = (state: 'fresh') => ({ cellId: '', state, sourceKey: '', marks: [] })
    // x = 10 / y = x + 1 / z = y + 1: the first ran again
    const t = setup([print('1')], now, {
      states: { a: st('fresh'), b: st('fresh'), c: st('fresh') },
      sequence: { order: ['a', 'b', 'c'], links: [{ from: 'a', to: 'b', names: ['x'], certain: true, status: 'old' }, { from: 'b', to: 'c', names: ['y'], certain: true, status: 'ran' }], missing: {}, opaque: [] }
    })
    expect((await t.go()).report.nowOutOfDate).toEqual(['cell 2', 'cell 3'])
    t.close()
  })
  it('waits on a run the person started, and never queues the cell again', async () => {
    const t = setup([print('mine')], now)
    let calls = 0
    Object.assign(t.coordinator, { getActiveCellId: () => 'a', getQueuedCellIds: () => [], enqueueCell: async () => { calls++ } })
    const waiting = t.runs.report(t.sess, 'a', 2000, undefined, true)
    setTimeout(() => t.coordinator.emit('run_finished', { sessionId: t.sess.sessionId, cellId: 'a', runId: 'p1', status: 'ok', outputs: [print('mine')] }), 50)
    expect((await waiting).report).toMatchObject({ status: 'ok', output: 'mine' })
    await t.runs.start(t.sess, 'a', 'mcp:t')
    expect(calls).toBe(0)
    t.close()
  })
  it("keeps its own run's result when the person runs the cell again at once", async () => {
    const t = setup([fail], now)
    Object.assign(t.coordinator, {
      enqueueCell: async (sid: string, cid: string) => {
        t.coordinator.emit('run_started', { sessionId: sid, cellId: cid, runId: 'agent', code: 'x = 1\na()' })
        t.coordinator.emit('run_finished', { sessionId: sid, cellId: cid, runId: 'agent', status: 'error', outputs: [fail] })
        // The person's run starts before this one's end is taken in, and clears the output
        t.coordinator.emit('run_started', { sessionId: sid, cellId: cid, runId: 'person', code: 'x = 1\na()' })
        t.sess.store.clearCellOutputs(cid)
        return [fail]
      }
    })
    expect((await t.go()).report).toMatchObject({ status: 'error', error: { name: 'ValueError' } })
    t.close()
  })
  it('a queued cell shows no output of an older run', async () => {
    let end: (() => void) | undefined
    const t = setup([print('old run')], () => new Promise<void>((r) => (end = r)))
    Object.assign(t.coordinator, { getActiveCellId: () => 'b', getQueuedCellIds: () => ['a'] })
    const r = (await t.go(30)).report
    expect(r).toMatchObject({ status: 'queued', output: '(not started yet)' })
    expect(r.runCount).toBeUndefined()
    end?.()
    t.close()
  })
  it('tundra_wait on a cell asking the person waits for the answer', async () => {
    let asked: string | null = 'Name: '
    let end!: () => void
    const t = setup([print('hi')], () => new Promise<void>((r) => (end = r)), {}, () => asked)
    expect((await t.go(30)).report.status).toBe('needs_input')
    setTimeout(() => { asked = null; end() }, 80)
    const started = Date.now()
    expect((await t.runs.report(t.sess, 'a', 2000, undefined, true)).report.status).toBe('ok')
    expect(Date.now() - started).toBeGreaterThan(50)
    t.close()
  })
  it('a batch that joins a run already going stops when that run fails', async () => {
    const t = setup([fail], now)
    const skipped: string[] = []
    Object.assign(t.coordinator, { getActiveCellId: () => 'a', getQueuedCellIds: () => [], enqueueCell: async () => [], skipRest: (_sid: string, batch: string) => skipped.push(batch) })
    await t.runs.start(t.sess, ['a', 'b'], 'mcp:t', 'batch-2')
    t.coordinator.emit('run_finished', { sessionId: t.sess.sessionId, cellId: 'a', runId: 'p', status: 'error', outputs: [fail] })
    await new Promise((r) => setTimeout(r, 10))
    expect(skipped).toEqual(['batch-2'])
    t.close()
  })
  it('a cell emptied while it runs still tells how that went', async () => {
    const t = setup([fail], now)
    const of = { sessionId: t.sess.sessionId, cellId: 'a' }
    t.coordinator.enqueueCell = async () => {
      t.coordinator.emit('run_started', { ...of, code: 'a()' })
      t.sess.store.updateCellSource('a', '', 'user')
      t.coordinator.emit('run_finished', { ...of, status: 'error' })
    }
    expect((await t.go()).report).toMatchObject({ status: 'error', error: { name: 'ValueError' } })
    t.close()
  })
  it('one that became text before its turn did not run', async () => {
    const t = setup([fail], now)
    t.coordinator.enqueueCell = async () => {
      // The person's own run of it, which failed just before
      t.coordinator.emit('run_started', { sessionId: t.sess.sessionId, cellId: 'a', code: 'a()' })
      t.coordinator.emit('run_finished', { sessionId: t.sess.sessionId, cellId: 'a', status: 'error' })
      return NOTHING_RAN
    }
    await t.runs.start(t.sess, 'a', 'm')
    t.sess.store.updateCellSource('a', 'x = 1', 'user')
    expect((await t.runs.report(t.sess, 'a', 500)).report).toMatchObject({ status: 'ok', output: expect.stringContaining('nothing ran') })
    t.close()
  })
  it('nothing is started in a notebook closed meanwhile', async () => {
    const t = setup([], now)
    const start = t.runs.start(t.sess, 'a', 'm')
    t.close()
    expect(await start).toBe(false)
    expect(t.calls()).toBe(0)
  })
  it('two agents at once run a cell once, and a batch is queued whole', async () => {
    const t = setup([], () => new Promise(() => {}))
    await Promise.all([t.runs.start(t.sess, 'a', 'm'), t.runs.start(t.sess, 'a', 'n')])
    expect(t.calls()).toBe(1)
    const start = t.runs.start(t.sess, ['b', 'c'], 'm', 'batch')
    expect(t.calls()).toBe(1)
    await start
    expect(t.calls()).toBe(3)
    expect(await t.runs.start(t.sess, 'a', 'm', 'x', () => false)).toBe(false)
    t.close()
  })
  it('a question is seen without waiting', async () => {
    const t = setup([], () => new Promise(() => {}), {}, () => 'Name: ')
    expect((await t.go(0)).report.status).toBe('needs_input')
    t.close()
  })
  it('a file is told once in a batch, and again when the same cell is asked', async () => {
    const d = mkdtempSync(join(tmpdir(), 'tundra-b-'))
    const t = setup([], async () => writeFileSync(join(d, 'out.txt'), 'x'))
    await t.sess.store.saveFile(join(d, 'n.ipynb'))
    await t.runs.start(t.sess, ['a', 'b'], 'm')
    for (const [id, n] of [['a', 1], ['b', undefined], ['a', 1]] as const) expect((await t.runs.report(t.sess, id, 500)).report.written?.length).toBe(n)
    t.close()
    rmSync(d, { recursive: true })
  })
  it('says when the code changed under the run', async () => {
    let end!: () => void
    const t = setup([print('1')], () => new Promise<void>((r) => (end = r)))
    await t.runs.start(t.sess, 'a', 'm')
    t.sess.store.updateCellSource('a', 'other', 'user')
    end()
    expect((await t.runs.report(t.sess, 'a', 2000)).report.warnings![0]).toContain('changed while it ran')
    t.close()
  })
})

describe('syntax', () => {
  const an = new CodeAnalyzer({ scriptPath: join(process.cwd(), 'resources/python/analyzer.py'), timeoutMs: 5000 })
  it.each([['x = 1', null], ['%matplotlib inline\nx = 1', null], ['%%bash\nls (', null], ['def f(:', 1], ['x = 1\ny = (', 2], ['', null]])('%j', async (src, line) => {
    const r = await an.syntax('python3', src as string)
    expect(r === null ? null : r.line).toBe(line)
  })
})
