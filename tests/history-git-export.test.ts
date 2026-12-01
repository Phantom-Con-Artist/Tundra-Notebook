import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { lineDiff } from '@shared/history'
import { CellHistory } from '../src/main/services/cell-history'
import { CodeAnalyzer } from '../src/main/services/code-analyzer'
import { buildScript, freePath, isUntouchedExport, writeScript } from '../src/main/services/export-service'
import { cellsOf, cleanNotebook, diffCells, GitService } from '../src/main/services/git-service'
import { buildSequence, type TreeCell } from '../src/main/services/notebook-tree'
import { PersistenceService } from '../src/main/services/persistence-service'
import { RunLedger } from '../src/main/services/run-ledger'
import { SessionManager } from '../src/main/services/session-manager'
import { NotebookStore } from '../src/main/notebookStore'

const script = join(process.cwd(), 'resources/python/analyzer.py')
let dir: string
const git = new GitService()
const sh = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: join(dir, '.cfg') } })
const raw = (cells: Array<[string, string, object?]>, extra = {}): string =>
  JSON.stringify({ cells: cells.map(([id, source, o]) => ({ id, cell_type: 'code', metadata: {}, source, execution_count: 3, outputs: [{ output_type: 'stream', name: 'stdout', text: 'secret' }], ...o })), metadata: { ...extra }, nbformat: 4, nbformat_minor: 5 })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tundra-git-'))
  writeFileSync(join(dir, '.cfg'), '[user]\n name = T\n email = t@example.com\n[init]\n defaultBranch = main\n')
  process.env.GIT_CONFIG_GLOBAL_BAK = process.env.HOME
  process.env.HOME = dir
  writeFileSync(join(dir, '.gitconfig'), readFileSync(join(dir, '.cfg')))
})
afterEach(() => {
  process.env.HOME = process.env.GIT_CONFIG_GLOBAL_BAK
  rmSync(dir, { recursive: true, force: true })
})

describe('notebook git', () => {
  const nb = (): string => join(dir, 'n.ipynb')
  it('makes a repository, commits code without outputs, and restores it', async () => {
    writeFileSync(nb(), raw([['a', 'x = 1']]))
    expect(await git.status(nb(), readFileSync(nb(), 'utf8'), dir)).toMatchObject({ root: null, initAt: dir })
    await git.init(dir)
    const one = raw([['a', 'x = 1'], ['b', 'y = 2']])
    const first = await git.commit(nb(), one, 'First\n\nBody')
    expect(first.message).toBe('First')
    expect(sh('show', 'HEAD:n.ipynb')).not.toContain('secret')
    expect((await git.status(nb(), one, dir)).changes).toEqual([])
    const two = raw([['b', 'y = 3'], ['c', 'z = 4']])
    expect((await git.status(nb(), two, dir)).changes.map((c) => `${c.kind} ${c.cellId}`).sort()).toEqual(['added c', 'changed b', 'removed a'])
    await git.commit(nb(), two, 'Second')
    expect((await git.log(nb())).map((c) => c.message)).toEqual(['Second', 'First'])
    expect(cellsOf(await git.show(nb(), first.hash)).map((c) => c.source)).toEqual(['x = 1', 'y = 2'])
    expect((await git.changesIn(nb(), first.hash)).every((c) => c.kind === 'added')).toBe(true)
    await expect(git.commit(nb(), two, 'Again')).rejects.toThrow('nothing to commit')
  })
  it('leaves other staged files alone', async () => {
    writeFileSync(nb(), raw([['a', '1']]))
    await git.init(dir)
    await git.commit(nb(), raw([['a', '1']]), 'one')
    writeFileSync(join(dir, 'other.txt'), 'hi')
    sh('add', 'other.txt')
    await git.commit(nb(), raw([['a', '2']]), 'two')
    expect(sh('show', '--name-only', '--format=', 'HEAD').trim()).toBe('n.ipynb')
    expect(sh('diff', '--cached', '--name-only').trim()).toBe('other.txt')
  })
  it('never runs programs a repository names', async () => {
    writeFileSync(nb(), raw([['a', '1']]))
    await git.init(dir)
    const trap = join(dir, 'trap.sh')
    const hit = join(dir, 'hit')
    writeFileSync(trap, `#!/bin/sh\ntouch ${hit}\ncat\n`, { mode: 0o755 })
    for (const [k, v] of [['core.fsmonitor', trap], ['core.hooksPath', join(dir, 'hooks')], ['filter.t.clean', trap], ['filter.t.smudge', trap], ['diff.external', trap], ['diff.t.textconv', trap], ['gpg.program', trap], ['commit.gpgSign', 'true'], ['log.showSignature', 'true'], ['core.pager', trap], ['core.sshCommand', trap]]) sh('config', k, v)
    writeFileSync(join(dir, '.gitattributes'), '*.ipynb filter=t diff=t\n')
    mkdirSync(join(dir, 'hooks'))
    for (const h of ['pre-commit', 'post-commit', 'reference-transaction', 'post-index-change', 'commit-msg']) writeFileSync(join(dir, 'hooks', h), `#!/bin/sh\ntouch ${hit}\n`, { mode: 0o755 })
    const c = await git.commit(nb(), raw([['a', '1']]), 'm')
    await git.status(nb(), raw([['a', '2']]), dir)
    await git.log(nb())
    await git.changesIn(nb(), c.hash)
    expect(existsSync(hit)).toBe(false)
  })
  it('refuses during a merge and for anything that is not a commit', async () => {
    writeFileSync(nb(), raw([['a', '1']]))
    await git.init(dir)
    await git.commit(nb(), raw([['a', '1']]), 'm')
    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), sh('rev-parse', 'HEAD'))
    expect((await git.status(nb(), raw([['a', '2']]), dir)).blocked).toContain('merge')
    await expect(git.commit(nb(), raw([['a', '2']]), 'x')).rejects.toThrow('merge')
    await expect(git.show(nb(), '--help')).rejects.toThrow('not a commit')
  })
  it('names with odd characters are paths, not patterns or options', async () => {
    const odd = join(dir, '-[a]* b.ipynb')
    writeFileSync(odd, raw([['a', '1']]))
    await git.init(dir)
    await git.commit(odd, raw([['a', '1']]), '--amend')
    expect((await git.log(odd)).map((c) => c.message)).toEqual(['--amend'])
  })
  it('lines up cells by id, then by text, and knows a move', () => {
    const c = (id: string, source: string) => ({ id, type: 'code' as const, source })
    expect(diffCells([c('a', '1'), c('b', '2'), c('d', '3')], [c('d', '3'), c('a', '1'), c('b', '2')])).toMatchObject([{ kind: 'moved', cellId: 'd' }])
    expect(diffCells([c('#0', 'x')], [c('new', 'x')])).toEqual([])
  })
  it('keeps machine paths and run markers out of commits', () => {
    const clean = cleanNotebook(raw([['a', 'x', { metadata: { tundra: { durationMs: 3, run: {}, pinned: true } } }]], { tundra: { updatedAt: 'now', environment: { pythonPath: '/home/me', gpuMode: 'auto' } } }))
    expect(clean).not.toMatch(/home\/me|durationMs|updatedAt/)
    expect(clean).toContain('pinned')
  })
})

describe('cell history', () => {
  const setup = () => {
    const p = new PersistenceService(':memory:')
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const ledger = new RunLedger(p.getDatabase())
    const h = new CellHistory(p.getDatabase(), ledger, sessions)
    const s = sessions.getActiveSession()
    const cell = s.store.insertCell(0, 'code', 'v1')
    const ran = (code: string, status: 'ok' | 'error'): void => {
      const runId = `r${Math.random()}`.replace('.', '')
      ledger.begin({ runId, notebookId: s.store.getDocument().id, sessionId: s.sessionId, cellId: cell.id, kernelLifeId: 'k', code, author: 'user' })
      ledger.finish(runId, { status })
    }
    return { h, s, cell, ran, id: s.store.getDocument().id, close: () => { sessions.disposeAll(); p.close() } }
  }
  const tick = () => new Promise((r) => setTimeout(r, 4))
  it('lists runs and checkpoints, newest first, without repeats', async () => {
    const { h, id, cell, ran, close } = setup()
    ran('v1', 'ok'); await tick(); ran('v1', 'ok'); await tick(); ran('v2', 'error')
    expect(h.versions(id, cell.id).map((v) => [v.code, v.runs, v.status])).toEqual([['v2', 1, 'error'], ['v1', 2, 'ok']])
    close()
  })
  it('restoring keeps what it replaces, and rollback finds the last good run', async () => {
    const { h, s, id, cell, ran, close } = setup()
    ran('v1', 'ok'); await tick()
    s.store.updateCellSource(cell.id, 'never run', 'user')
    expect(h.rollback(s, cell.id)).toBe(true)
    expect(s.store.getCell(cell.id)!.source).toBe('v1')
    const kept = h.versions(id, cell.id).find((v) => v.code === 'never run')!
    expect(kept.reason).toBe('restored')
    h.restore(s, cell.id, kept.id)
    expect(s.store.getCell(cell.id)!.source).toBe('never run')
    expect(() => h.restore(s, cell.id, 'run:nope')).toThrow('no longer kept')
    close()
  })
  it('keeps deleted cells and code an agent replaced', () => {
    const { h, s, id, cell, close } = setup()
    s.store.updateCellSource(cell.id, 'agent code', 'mcp:x')
    expect(h.versions(id, cell.id).find((v) => v.reason === 'agent')!.code).toBe('v1')
    const at = s.store.getDocument().cells.findIndex((c) => c.id === cell.id)
    s.store.deleteCell(cell.id)
    expect(h.deleted(s.store.getDocument())[0]).toMatchObject({ cellId: cell.id, code: 'agent code' })
    h.recover(s, cell.id)
    expect(s.store.getDocument().cells.findIndex((c) => c.id === cell.id)).toBe(at)
    expect(h.deleted(s.store.getDocument())).toEqual([])
    close()
  })
  it('a notebook restore keeps every cell it changes, and unchanged output', () => {
    const { h, s, id, cell, close } = setup()
    const before = s.store.serializeDocument()
    s.store.updateCellSource(cell.id, 'v2', 'user')
    const added = s.store.insertCell(1, 'code', 'extra')
    const cells = s.store.cellsFrom(before)
    h.keepAll(s.store.getDocument(), cells)
    s.store.replaceCells(cells)
    expect(s.store.getCell(cell.id)!.source).toBe('v1')
    expect(h.versions(id, cell.id).some((v) => v.code === 'v2')).toBe(true)
    expect(h.deleted(s.store.getDocument()).map((d) => d.cellId)).toEqual([added.id])
    close()
  })
})

describe('lineDiff', () => {
  it('rebuilds both sides', () => {
    const a = 'a\nb\nc\nd'
    const b = 'a\nx\nc\nd\ne'
    const d = lineDiff(a, b)
    expect(d.filter((l) => l.kind !== 'add').map((l) => l.text).join('\n')).toBe(a)
    expect(d.filter((l) => l.kind !== 'del').map((l) => l.text).join('\n')).toBe(b)
    expect(lineDiff('', '')).toEqual([])
  })
})

describe('names and sequence', () => {
  const an = new CodeAnalyzer({ scriptPath: script, timeoutMs: 5000 })
  const names = (src: string) => an.names('python3', src)
  const tree = async (...cells: Array<[string, string, number?, string?]>): Promise<TreeCell[]> =>
    Promise.all(cells.map(async ([id, src, order, ran]) => ({ id, names: await names(src), run: order ? { order, names: await names(ran ?? src), done: true } : null })))
  const brief = (t: TreeCell[]) => buildSequence(t).links.map((l) => `${l.from}>${l.to} ${l.names.join(',')} ${l.status}`)

  it.each([
    ['x = y', { reads: ['y'], writes: ['x'] }],
    ['def f(a, b=c):\n    return a + g', { reads: ['c'], maybeReads: ['g'], writes: ['f'] }],
    ['[i for i in xs if i > lim]', { reads: ['xs'], maybeReads: ['lim'] }],
    ['x = 1\nprint(x)', { reads: ['print'], writes: ['x'], builtins: ['print'] }],
    ['x += 1', { reads: ['x'], writes: ['x'] }],
    ['df["a"] = 1', { reads: ['df'], writes: [], mutations: ['df'] }],
    ['xs.append(v)', { reads: ['v', 'xs'], mutations: ['xs'] }],
    ['if a:\n    b = c', { reads: ['a'], maybeReads: ['c'], maybeWrites: ['b'] }],
    ['import os.path as p, sys', { writes: ['p', 'sys'] }],
    ['class A(B):\n    k = d\n    def m(self):\n        return q', { reads: ['B', 'd'], maybeReads: ['q'], writes: ['A'] }],
    ['def f():\n    global z\n    z = 1', { maybeWrites: ['z'], writes: ['f'] }],
    ['with open(p) as fh:\n    t = fh.read()', { reads: ['open', 'p'], writes: ['fh', 't'] }],
    ['lambda q: q + w', { maybeReads: ['w'] }],
    ['match v:\n    case {"k": n}:\n        print(n)', { reads: ['v'], maybeWrites: ['n'] }],
    ['f"{a:{b}}"', { reads: ['a', 'b'] }],
    ['exec("x=1")', { opaque: ['exec()'] }],
    ['%matplotlib inline\nx = y', { reads: ['y'], writes: ['x'] }],
    ['%%time\nx = y', { reads: ['y'], writes: ['x'] }],
    ['for i in xs:\n    t = i', { reads: ['xs'], maybeWrites: ['i', 't'] }]
  ])('%s', async (src, want) => expect(await names(src as string)).toMatchObject(want))
  it('does not guess about other languages', async () => expect(await names('%%bash\nls')).toBeNull())

  it('takes the nearest provider above', async () => {
    expect(brief(await tree(['a', 'df = 1'], ['b', 'df = df + 1'], ['c', 'print(df)']))).toEqual(['a>b df planned', 'b>c df planned'])
  })
  it('a change in place builds on the definition', async () => {
    expect(brief(await tree(['a', 'xs = []'], ['b', 'xs.append(1)'], ['c', 'xs']))).toEqual(['a>b xs planned', 'b>c xs planned', 'a>c xs planned'])
  })
  it('run order decides what is confirmed', async () => {
    expect(brief(await tree(['a', 'x = 1', 1], ['b', 'x', 2]))).toEqual(['a>b x ran'])
    expect(brief(await tree(['a', 'x = 1', 3], ['b', 'x', 2]))).toEqual(['a>b x old'])
    expect(brief(await tree(['a', 'x = 1', 1], ['z', 'y = 1', 3], ['b', 'x', 2]))).toEqual(['a>b x ran'])
    expect(buildSequence(await tree(['a', 'x = 1', 1], ['b', 'x', 3], ['z', 'x = 9', 2])).links[0]).toMatchObject({ from: 'a', to: 'b', status: 'other', actual: 'z' })
  })
  it('a deleted cell can still be the source', async () => {
    const t = await tree(['a', 'x = 1', 1], ['b', 'x', 3])
    expect(buildSequence(t, [{ id: 'gone', order: 2, names: await names('x = 5') }]).links[0]).toMatchObject({ status: 'other', actual: 'gone' })
  })
  it('names what is missing, and where it is defined too late', async () => {
    expect(buildSequence(await tree(['a', 'print(x, y)'], ['b', 'x = 1'])).missing).toEqual({ a: [{ name: 'x', definedBelow: 'b' }, { name: 'y', definedBelow: null }] })
    expect(buildSequence(await tree(['a', 'from os import *'], ['b', 'getcwd()'])).missing).toEqual({})
  })
  it('stays quick with many cells', async () => {
    const n = await names('x = x + 1')
    const t = Array.from({ length: 1000 }, (_, i): TreeCell => ({ id: `${i}`, names: n, run: { order: i + 1, names: n, done: true } }))
    const at = performance.now()
    expect(buildSequence(t).links).toHaveLength(999)
    expect(performance.now() - at).toBeLessThan(400)
  })
})

describe('export', () => {
  const build = async (cells: Array<['code' | 'markdown', string]>) => {
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    store.replaceCells(cells.map(([cell_type, source], i) => ({ id: `${i}`, cell_type, source, metadata: {}, execution_count: null, outputs: [] })))
    return buildScript({ doc: { ...store.getDocument(), name: 'n.ipynb', filePath: join(dir, 'n.ipynb') }, snapshot: null, pythonPath: 'python3', scriptPath: script })
  }
  const run = (s: string): string => {
    writeFileSync(join(dir, 'o.py'), s)
    return execFileSync('python3', [join(dir, 'o.py')], { encoding: 'utf8' })
  }
  it('the script runs and prints what the notebook showed', async () => {
    const { script: s, notes } = await build([
      ['markdown', '# Title\n\nWords "here" \\ and """more"""'],
      ['code', '%matplotlib inline\nimport math\nfrom __future__ import annotations'],
      ['code', 'def area(r):\n    """Doc\n\n\n    string  \n    """\n    return math.pi * r ** 2'],
      ['code', 'a = area(2)\na'],
      ['code', 'import json\njson.dumps({"a": 1});'],
      ['code', 'é = "ü"; (é\n  .upper())'],
      ['code', 'display(1)\nNone'],
      ['code', '%%bash\nexit 3']
    ])
    expect(run(s)).toBe('12.566370614359172\nÜ\n1\n')
    expect(s.indexOf('import json')).toBeLessThan(s.indexOf('def area'))
    expect(s).toContain('# /// script')
    expect(s).toContain('string  \n')
    expect(notes).toEqual(['Cell 8 is not Python and is kept as a comment.'])
  })
  it('does not move an import whose place matters', async () => {
    const { script: s } = await build([['code', 'import sys\nsys.path.append("x")\nimport json'], ['code', 'loads = 1'], ['code', 'from json import loads']])
    expect(s.indexOf('sys.path')).toBeLessThan(s.indexOf('import json'))
    expect(s.indexOf('loads = 1')).toBeLessThan(s.indexOf('from json import loads'))
  })
  it('shell lines become comments, and say so', async () => {
    const { script: s, notes } = await build([['code', 'x = 1\n!rm -rf /\nif x:\n    !ls\n    y = 2\nprint(y)'], ['code', 's = """\n!not a command\n"""\nprint(len(s))']])
    expect(run(s)).toBe('2\n16\n')
    expect(notes).toHaveLength(2)
  })
  it('never replaces a file it did not write', async () => {
    const path = join(dir, 'n.py')
    const nb = join(dir, 'n.ipynb')
    expect(await freePath(nb)).toBe(path)
    await writeScript(path, 'print(1)\n')
    expect(isUntouchedExport(readFileSync(path, 'utf8'))).toBe(true)
    expect(await freePath(nb)).toBe(path)
    writeFileSync(path, readFileSync(path, 'utf8') + '# mine\n')
    expect(await freePath(nb)).toBeNull()
    await writeScript(join(dir, 'n.html'), '<p>', 'html')
    expect(await freePath(nb, 'html')).toBe(join(dir, 'n.html'))
  })
})
void vi
