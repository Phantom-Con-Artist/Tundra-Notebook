// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawn } from 'child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import http from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { lineDiff } from '@shared/history'
import type { NotebookCell } from '@shared/types'
import { NotebookStore } from '../src/main/notebookStore'
import { applyBatch, BatchLog, versionOf } from '../src/main/services/cell-batch'
import { CodeAnalyzer } from '../src/main/services/code-analyzer'
import { toMarkdown } from '../src/main/services/document-export'
import { buildScript, renameInCells } from '../src/main/services/export-service'
import { GitService } from '../src/main/services/git-service'
import { buildSequence } from '../src/main/services/notebook-tree'
import { PersistenceService } from '../src/main/services/persistence-service'
import { SessionManager } from '../src/main/services/session-manager'
import { renderLatex, renderMarkdown } from '@renderer/lib/markdown'
import { safeSvgUrl } from '@renderer/lib/mime'
import { installName } from '@renderer/lib/packages'
import { equal } from '@renderer/lib/share-cells'
import { revertAtCursor } from '@renderer/lib/state-marks'
import { phrase, serverName } from '@renderer/lib/worklog'

// Found by the second outside review, 2026-12-01. Each failed before its fix.
const script = join(process.cwd(), 'resources/python/analyzer.py')
const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'tundra-r2-'))
  dirs.push(d)
  return d
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
const c = (id: string, source: string, cell_type: NotebookCell['cell_type'] = 'code'): NotebookCell => ({ id, cell_type, source, metadata: {}, execution_count: null, outputs: [] })
const exported = async (sources: string[], name = 'n.ipynb') => {
  const store = new NotebookStore({ autosaveDelayMs: 0 })
  store.replaceCells(sources.map((s, i) => c(`c${i}`, s)))
  return buildScript({ doc: { ...store.getDocument(), name, filePath: null }, snapshot: null, pythonPath: 'python3', scriptPath: script })
}
const run = (s: string): string => execFileSync('python3', ['-c', s], { encoding: 'utf8' })
const rename = async (source: string) => {
  const r = await renameInCells('python3', script, [{ id: '0', number: 1, source }], 'x', 'y')
  return { ...r, now: r.cells[0]?.source ?? source }
}

describe('exported scripts', () => {
  it('a file name cannot become code', async () => {
    const { script: s } = await exported(['x = 1'], 'evil"""; print("INJECTED"); """\\.ipynb')
    expect(run(s)).toBe('')
  })
  it('a bare tuple is one value', async () => expect(run((await exported(['x = 1\nx, 2'])).script)).toBe('(1, 2)\n'))
  it('a comment that asks is still Python', async () => expect(run((await exported(['%matplotlib inline\nx = 42  # is this right?\nprint(x)'])).script)).toBe('42\n'))
  it('half a character does not stop it', async () => expect((await exported(["s = '\ud800'\ns", 'print(1)'])).script).toContain('print(1)'))
})

describe('renames', () => {
  it('leave nonlocal alone', async () => {
    const src = 'x = 1\ndef f():\n    x = 10\n    def g():\n        nonlocal x\n        x = 20\n    g()\n    return x\nprint(f())'
    const r = await rename(src)
    expect(r.problems).toEqual([])
    expect(run(r.now)).toBe(run(src))
  })
  it('see names a match pattern binds', async () => expect((await rename('x = 1\nmatch 2:\n    case y:\n        pass')).problems.join()).toContain('already uses y'))
  it('find the name, not a comment', async () => {
    const r = await rename('try:\n    1 / 0\nexcept (\n    ZeroDivisionError,  # handle as x\n) as x:\n    z = x')
    expect(r.now).toContain('# handle as x\n) as y')
  })
  it('refuse when a magic uses it', async () => expect((await rename("x = 'a'\n!echo {x}")).problems.join()).toContain('magic'))
})

describe('links', () => {
  const an = new CodeAnalyzer({ scriptPath: script, timeoutMs: 5000 })
  const tree = (...cells: Array<[string, string, number?]>) => Promise.all(cells.map(async ([id, s, order]) => ({ id, names: await an.names('python3', s), run: order ? { order, names: await an.names('python3', s), done: true } : null })))
  it('a function uses what stands above its call', async () => {
    const s = buildSequence(await tree(['a', 'k = 1', 1], ['b', 'def f():\n    return k', 2], ['c', 'k = 100', 5], ['d', 'f()', 4]))
    expect(s.links.find((l) => l.from === 'c' && l.to === 'd')).toMatchObject({ via: 'b', status: 'old', certain: true })
    expect(s.links.some((l) => l.from === 'a' && l.to === 'd')).toBe(false)
  })
  it('a branch is not a function', async () => {
    const s = buildSequence(await tree(['a', 'secret = 1'], ['b', 'if False:\n    _ = secret\nx = 2'], ['c', 'print(x)']))
    expect(s.links.some((l) => l.from === 'a' && l.to === 'c')).toBe(false)
  })
  it('nonlocal is not the notebook', async () => expect(await an.names('python3', 'def f():\n    s = 1\n    def g():\n        nonlocal s\n        s += 1\n    return s')).toMatchObject({ maybeReads: [], maybeWrites: [], writes: ['f'] }))
  it('ids every object has are harmless', async () => {
    expect(() => buildSequence([{ id: 'constructor', names: { reads: ['q'], maybeReads: [], writes: [], maybeWrites: [], mutations: [], builtins: [], opaque: [] }, run: null }])).not.toThrow()
    const d = tmp()
    writeFileSync(join(d, 'p.ipynb'), JSON.stringify({ cells: ['__proto__', 'toString', 'a b', 'ok', 'ok'].map((id) => ({ id, cell_type: 'code', source: 'x', metadata: {}, execution_count: null, outputs: [] })), metadata: {}, nbformat: 4, nbformat_minor: 5 }))
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    const ids = (await store.openFile(join(d, 'p.ipynb'))).cells.map((x) => x.id)
    expect(new Set(ids).size).toBe(5)
    expect(ids.every((id) => /^[\w-]+$/.test(id) && !(id in {}))).toBe(true)
  })
})

describe('large inputs', () => {
  it('diff and markdown do not overflow', () => {
    const big = 'line\n'.repeat(200_000)
    expect(lineDiff(big, `CHANGED\n${big.slice(5)}`).length).toBeGreaterThan(200_000)
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    store.replaceCells([c('a', '` '.repeat(200_000))])
    expect(() => toMarkdown(store.getDocument(), 'f')).not.toThrow()
  })
})

describe('changes by agents', () => {
  it('an undo belongs to its notebook', () => {
    const log = new BatchLog()
    const before = [c('s', 'x = 1')]
    const { cells } = applyBatch(before, [{ op: 'edit', cellId: 's', source: 'x = 2' }], 'm')
    log.record('sess', 'nb1', before, cells)
    expect(() => log.undo('sess', 'nb2', undefined, cells)).toThrow('no such change')
  })
  it('a merge checks the cell it swallows', () => {
    const read = [c('a', 'a = 1'), c('b', 'b = 2')]
    const typed = [read[0], { ...read[1], source: 'b = 999  # mine' }]
    const v = versionOf(read[0])
    expect(() => applyBatch(typed, [{ op: 'merge', cellId: 'a', version: v }], 'm')).toThrow('nextVersion')
    expect(() => applyBatch(typed, [{ op: 'merge', cellId: 'a', version: v, nextVersion: versionOf(read[1]) }], 'm')).toThrow('changed since')
  })
  it('back to text leaves no output behind', () => {
    const log = new BatchLog()
    const before = [c('a', '# h', 'markdown')]
    const { cells } = applyBatch(before, [{ op: 'type', cellId: 'a', cellType: 'code' }], 'm')
    log.record('s', 'n', before, cells)
    const ran = [{ ...cells[0], execution_count: 7, outputs: [{ output_type: 'stream' as const, name: 'stdout' as const, text: 'x' }] }]
    expect(log.undo('s', 'n', undefined, ran).cells[0]).toMatchObject({ cell_type: 'markdown', outputs: [], execution_count: null })
  })
})

describe('files and git', () => {
  it('two names for one file are one notebook', async () => {
    const d = tmp()
    const real = join(d, 'real.ipynb')
    writeFileSync(real, JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }))
    symlinkSync(real, join(d, 'link.ipynb'))
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const a = await sessions.openFileInSession(real)
    expect((await sessions.openFileInSession(join(d, 'link.ipynb'))).sessionId).toBe(a.sessionId)
    expect(() => sessions.assertNotOpenElsewhere(join(d, 'link.ipynb'), 'other')).toThrow()
    sessions.disposeAll()
  })
  it('renaming a file to itself keeps its identity', () => {
    const p = new PersistenceService(':memory:')
    const id = p.resolveNotebookId('/x.ipynb', 'nb-1')
    p.moveNotebook('/x.ipynb', '/x.ipynb', 'x.ipynb')
    expect(p.resolveNotebookId('/x.ipynb', 'nb-1')).toBe(id)
    p.close()
  })
  it('commits at the same moment stay apart, and odd messages survive', async () => {
    const d = tmp()
    const home = process.env.HOME
    process.env.HOME = d
    writeFileSync(join(d, '.gitconfig'), '[user]\n name = T\n email = t@example.com\n')
    const git = new GitService()
    const raw = (s: string): string => JSON.stringify({ cells: [{ id: 'a', cell_type: 'code', source: s, metadata: {} }], metadata: {}, nbformat: 4, nbformat_minor: 5 })
    for (const n of ['one', 'two']) writeFileSync(join(d, `${n}.ipynb`), raw(n))
    await git.init(d)
    await Promise.all([git.commit(join(d, 'one.ipynb'), raw('1'), 'one'), git.commit(join(d, 'two.ipynb'), raw('2'), 'fix\x1fbug')])
    const files = (rev: string): string => execFileSync('git', ['show', '--name-only', '--format=', rev], { cwd: d, encoding: 'utf8' }).trim()
    expect([files('HEAD~1'), files('HEAD')]).toEqual(['one.ipynb', 'two.ipynb'])
    expect((await git.log(join(d, 'two.ipynb')))[0].message).toBe('fix bug')
    process.env.HOME = home
  })
})

describe('the proxy', () => {
  it('keeps order, keeps ids and never prints anything but JSON', async () => {
    const seen: string[] = []
    const srv = http.createServer((req, res) => {
      let b = ''
      req.on('data', (d) => (b += d))
      req.on('end', () => {
        const m = JSON.parse(b)
        seen.push(`${m.method}:${req.headers['mcp-session-id'] ?? 'none'}`)
        if (m.method === 'bad') return res.writeHead(500).end('not json')
        setTimeout(() => res.writeHead(200, { 'mcp-session-id': 'S', 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} })), m.method === 'initialize' ? 120 : 1)
      })
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const p = spawn('node', ['resources/mcp/stdio-proxy.mjs', '--url', `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`])
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    for (const m of ['{"jsonrpc":"2.0","id":1,"method":"initialize"}', '{"jsonrpc":"2.0","id":2,"method":"tools/list"}', '{not-json', '{"jsonrpc":"2.0","id":3,"method":"bad"}']) p.stdin.write(`${m}\n`)
    await new Promise((r) => setTimeout(r, 900))
    p.kill()
    srv.close()
    const lines = out.trim().split('\n').map((l) => JSON.parse(l))
    expect(seen.slice(0, 2)).toEqual(['initialize:none', 'tools/list:S'])
    expect(lines.map((l) => l.id).sort()).toEqual([1, 2, 3, null])
    expect(lines.find((l) => l.id === 3).error).toBeTruthy()
  })
})

describe('the proxy, when Tundra stops', () => {
  it('answers what was only half answered, batches too, and keeps starting order', async () => {
    const seen: string[] = []
    const srv = http.createServer((req, res) => {
      let b = ''
      req.on('data', (d) => (b += d))
      req.on('end', () => {
        const m = JSON.parse(b)
        seen.push(Array.isArray(m) ? 'batch' : m.method)
        const h = { 'mcp-session-id': 'S' }
        if (Array.isArray(m)) return res.writeHead(200, { ...h, 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: 8, result: {} })}\n\n`)
        if (m.method === 'half') return res.writeHead(200, { ...h, 'content-type': 'text/event-stream' }).end(`: working\n\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`)
        if (m.method.startsWith('notifications')) return setTimeout(() => res.writeHead(202, h).end(), 80)
        setTimeout(() => res.writeHead(200, { ...h, 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} })), 40)
      })
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const p = spawn('node', ['resources/mcp/stdio-proxy.mjs', '--url', `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`])
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    const until = Date.now() + 3000
    while (!out && Date.now() < until) await new Promise((r) => setTimeout(r, 5))
    p.stdin.write('{"jsonrpc":"2.0","id":7,"method":"half"}\n[{"jsonrpc":"2.0","id":8,"method":"x"},{"jsonrpc":"2.0","id":9,"method":"y"}]\n')
    await new Promise((r) => setTimeout(r, 900))
    p.kill()
    srv.close()
    expect(seen.slice(0, 2)).toEqual(['initialize', 'notifications/initialized'])
    const by = (id: number): Record<string, unknown> => out.trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.id === id)
    expect(by(7).error).toBeTruthy()
    expect(by(8).result).toBeTruthy()
    expect(by(9).error).toBeTruthy()
  })
})

describe('the proxy, for an agent of the newer protocol', () => {
  it('sends it on to initialize, and passes no error that is nobody\'s', async () => {
    const seen: string[] = []
    const srv = http.createServer((req, res) => {
      let b = ''
      req.on('data', (d) => (b += d))
      req.on('end', () => {
        const m = JSON.parse(b)
        seen.push(m.method)
        // As Tundra's server answers whatever comes before initialize
        if (m.method !== 'initialize' && !req.headers['mcp-session-id']) return res.writeHead(400, { 'content-type': 'application/json' }).end('{"jsonrpc":"2.0","error":{"code":-32000,"message":"Bad Request: Server not initialized"},"id":null}')
        res.writeHead(200, { 'mcp-session-id': 'S', 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }))
      })
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const p = spawn('node', ['resources/mcp/stdio-proxy.mjs', '--url', `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`])
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    // What agy 1.5.21 sends, and a question too early
    for (const m of ['{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{}}', '{"jsonrpc":"2.0","method":"notifications/roots/list_changed","params":{}}', '{"jsonrpc":"2.0","id":2,"method":"tools/list"}', '{"jsonrpc":"2.0","id":3,"method":"initialize"}', '{"jsonrpc":"2.0","id":4,"method":"tools/list"}']) p.stdin.write(`${m}\n`)
    await new Promise((r) => setTimeout(r, 900))
    p.kill()
    srv.close()
    const lines = out.trim().split('\n').map((l) => JSON.parse(l))
    expect(seen).toEqual(['tools/list', 'initialize', 'tools/list'])
    expect(lines.map((l) => l.id)).toEqual([1, 2, 3, 4])
    expect(lines[0].error.code).toBe(-32601)
    expect(lines[1].error).toBeTruthy()
    expect(lines[3].result).toBeTruthy()
  })
})

describe('untrusted text in the app', () => {
  it('content cannot dress itself as math', () => {
    expect(renderMarkdown('<div class="katex" data-math="" style="position:fixed">x</div>')).not.toContain('style')
    expect(renderMarkdown('$x^2$')).toContain('style')
    expect(renderLatex('x')).not.toContain('data-math')
  })
  it('odd names and half characters do not throw', () => {
    for (const name of ['tundra_constructor', 'tundra___proto__', 'mcp__constructor__x']) expect(() => phrase({ name })).not.toThrow()
    expect(serverName('constructor')).toBe('Constructor')
    expect(safeSvgUrl('<svg>\ud800</svg>')).toContain('%EF%BF%BD')
    expect(installName('constructor')).toEqual({ name: 'constructor', sure: false })
    expect(equal({ a: undefined }, { b: 1 })).toBe(false)
  })
  it('revert does nothing in a text cell', () => {
    const view = new EditorView({ state: EditorState.create({ doc: 'text' }) })
    expect(revertAtCursor(view)).toBe(false)
    view.destroy()
  })
})

// Round 3
describe('a malformed request', () => {
  it('is answered, not thrown', async () => {
    const { TundraMcpServer } = await import('../src/main/mcpServer')
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const server = new TundraMcpServer(sessions, {} as never, {} as never)
    await server.start()
    const net = await import('net')
    const answer = await new Promise<string>((done) => {
      const s = net.connect(server.getStatus().port!, '127.0.0.1', () => s.write('GET //[::1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'))
      let out = ''
      s.on('data', (d) => (out += d))
      s.on('close', () => done(out))
    })
    expect(answer).toContain('400')
    await server.stop()
    sessions.disposeAll()
  })
})
describe('opening', () => {
  const nb = (d: string, n: string, id?: string): string => {
    const f = join(d, n)
    writeFileSync(f, JSON.stringify({ cells: [], metadata: id ? { tundra: { notebookId: id } } : {}, nbformat: 4, nbformat_minor: 5 }))
    return f
  }
  it('two files at once get a tab each', async () => {
    const d = tmp()
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    await sessions.openFileInSession(nb(d, '0.ipynb'))
    const [a, b] = await Promise.all([sessions.openFileInSession(nb(d, '1.ipynb')), sessions.openFileInSession(nb(d, '2.ipynb'))])
    expect(a.sessionId).not.toBe(b.sessionId)
    sessions.disposeAll()
  })
  it('a failed open does not block the next', async () => {
    const d = tmp()
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    await expect(sessions.openFileInSession(join(d, 'none.ipynb'))).rejects.toThrow()
    await expect(sessions.openFileInSession(nb(d, '1.ipynb'))).resolves.toBeTruthy()
    sessions.disposeAll()
  })
  it('a link keeps the identity of its file', () => {
    const d = tmp()
    const real = nb(d, 'real.ipynb', 'nb-1')
    symlinkSync(real, join(d, 'link.ipynb'))
    const p = new PersistenceService(':memory:')
    expect(p.resolveNotebookId(real, 'nb-1')).toBe('nb-1')
    expect(p.resolveNotebookId(join(d, 'link.ipynb'), 'nb-1')).toBe('nb-1')
    p.close()
  })
})
describe('run health and diffs', () => {
  it('a full GPU outranks a memory warning', async () => {
    const { runHealth } = await import('@renderer/lib/run-health')
    expect(runHealth({ now: 9, startedAt: 0, samples: [{ at: 9, kernelPid: 1, cpuPercent: 0, ramMb: 9000, ramTotalMb: 16000, ramFreeMb: 6000, vramUsedMb: 15800, vramTotalMb: 16000 }] }).word).toBe('GPU FULL')
  })
  it('Windows line endings are not changes', async () => {
    const { diffDecorations } = await import('@renderer/lib/agent-diff')
    expect(diffDecorations(EditorState.create({ doc: 'x\r\ny' }), 'x\r\ny').size).toBe(0)
  })
  it('each notebook keeps its own start times', async () => {
    const { startKey, useDisciplineStore } = await import('@renderer/stores/discipline-store')
    const snap = (sessionId: string, state: 'running' | 'fresh') => ({ sessionId, notebookId: sessionId, states: { c1: { cellId: 'c1', state, sourceKey: '', marks: [] } }, checksAvailable: true, historyAvailable: true })
    const set = useDisciplineStore.getState().setSnapshot
    set(snap('s1', 'running'))
    const at = useDisciplineStore.getState().started[startKey('s1', 'c1')]
    set(snap('s2', 'fresh'))
    set(snap('s1', 'running'))
    expect(useDisciplineStore.getState().started[startKey('s1', 'c1')]).toBe(at)
    set(snap('s1', 'fresh'))
    expect(useDisciplineStore.getState().started).toEqual({})
  })
})

// Round 4
describe('more from the outside review', () => {
  it.each(['\r', '\f', '\u2028', '\x85'])('%j cannot end a comment in a script', async (end) => {
    expect(run((await exported([`%%bash${end}print('INJECTED')`])).script)).toBe('')
  })
  it('many magics are read in one pass', async () => {
    const an = new CodeAnalyzer({ scriptPath: script, timeoutMs: 1500 })
    expect(await an.names('python3', '!x\n'.repeat(2500))).not.toBeNull()
    expect(an.available('python3')).toBe(true)
    an.dispose()
  })
  it.each([
    ['s = """\n!no\n"""\n!yes', 1],
    ['x = (\n  5\n  % 3\n)\n!yes', 1],
    ["y = 'a\\\n!no'\n!yes", 1],
    ["z = 'it\\'s'  # '\n!yes", 1]
  ])('magics in %j', async (src, n) => expect((await exported([src as string])).notes).toHaveLength(n as number))
  it('type parameters are their own names', async () => {
    const src = 'x = 1\ndef f[x](a: x) -> x:\n    return a\nprint(x, f(2))'
    const r = await rename(src)
    expect(r.problems).toEqual([])
    expect(run(r.now)).toBe(run(src))
    expect((await rename('x = 42\ndef f[y]():\n    return x')).problems.join()).toContain('already uses y')
  })
  it('a worse link is not hidden by a better one', async () => {
    const an = new CodeAnalyzer({ scriptPath: script, timeoutMs: 5000 })
    const cells = await Promise.all(([['a', 'k = 1', 3], ['b', 'def f():\n    return k', 1], ['c', 'a_var = 1\nk = 2', 2], ['d', 'print(a_var, f())', 4]] as const).map(async ([id, s, order]) => ({ id, names: await an.names('python3', s), run: { order, names: await an.names('python3', s), done: true } })))
    expect(buildSequence(cells).links.find((l) => l.from === 'c' && l.to === 'd')).toMatchObject({ status: 'other', actual: 'a' })
    an.dispose()
  })
  it('odd folders, lines, files and commits', async () => {
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    store.replaceCells([{ ...c('a', 'x'), outputs: [{ output_type: 'display_data', data: { 'image/png': 'AA==' } }] }])
    expect(() => toMarkdown(store.getDocument(), 'bad\ud800')).not.toThrow()
    expect(toMarkdown(store.getDocument(), 'd (1)').markdown).toContain('d%20%281%29/')
    expect(() => applyBatch([c('a', 'x\ny')], [{ op: 'split', cellId: 'a', line: NaN }], 'm')).toThrow()
    const { freePath } = await import('../src/main/services/export-service')
    const d = tmp()
    writeFileSync(join(d, 'n.pdf'), '')
    expect(await freePath(join(d, 'n.ipynb'), 'pdf')).toBeNull()
    const { cellsOf } = await import('../src/main/services/git-service')
    for (const raw of ['nope', 'null', '[]', '{"cells":[null,3]}']) expect(cellsOf(raw)).toEqual([])
  })
  it('sends the latest, at once when quiet and always in the end', async () => {
    const { latest } = await import('../src/main/services/latest')
    const sent: number[] = []
    let v = 0
    const l = latest(30, () => sent.push(v))
    for (v = 1; v <= 50; v++) l.poke()
    v = 50
    await new Promise((r) => setTimeout(r, 60))
    expect(sent).toEqual([1, 50])
    v = 51
    l.flush()
    expect(sent.at(-1)).toBe(51)
  })
})
