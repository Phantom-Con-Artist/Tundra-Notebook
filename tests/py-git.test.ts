import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NotebookStore } from '../src/main/notebookStore'
import { Arctic } from '../src/main/services/arctic'
import { GitService } from '../src/main/services/git-service'
import { PersistenceService } from '../src/main/services/persistence-service'
import { SessionManager } from '../src/main/services/session-manager'
import { VaultService } from '../src/main/services/vault-service'
import { copyPath, hasConflictMarks, PyCopy } from '../src/main/services/py-copy'

const arctic = new Arctic(join(process.cwd(), 'resources/arctic/worker.cjs'))
let dir: string
let home: string | undefined
let memory: Map<string, unknown>
let copy: PyCopy
let git: GitService
const nb = (): string => join(dir, 'n.ipynb')
const py = (): string => join(dir, 'n.nb.py')
const disk = (): string => readFileSync(py(), 'utf8')
const sh = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
type C = [string, string, object?]
const raw = (cells: C[], meta: object = {}): string =>
  JSON.stringify({
    cells: cells.map(([id, source, o]) => ({ id, cell_type: 'code', metadata: {}, source, execution_count: 3, outputs: [{ output_type: 'stream', name: 'stdout', text: 'secret' }], ...o })),
    metadata: { tundra: { app: 'tundra-notebook', updatedAt: String(Math.random()) }, ...meta }, nbformat: 4, nbformat_minor: 5
  })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tundra-py-'))
  home = process.env.HOME
  process.env.HOME = dir
  writeFileSync(join(dir, '.gitconfig'), '[user]\n name = T\n email = t@example.com\n[init]\n defaultBranch = main\n')
  memory = new Map()
  copy = new PyCopy(arctic, { getPreference: (k, f) => (memory.has(k) ? (memory.get(k) as typeof f) : f), setPreference: (k, v) => void memory.set(k, v) })
  git = new GitService(copy)
  writeFileSync(nb(), raw([['a', 'x = 1']]))
})
afterEach(() => {
  process.env.HOME = home
  rmSync(dir, { recursive: true, force: true })
})
afterAll(() => arctic.dispose())

describe('the .nb.py', () => {
  it('holds code and text, never output or run data, and is the same every time', async () => {
    const one = await copy.render(raw([['a', 'x = 1', { metadata: { tundra: { run: { codeHash: 'q' }, durationMs: 3 }, tags: ['t'] } }]]))
    const two = await copy.render(raw([['a', 'x = 1', { metadata: { tags: ['t'], tundra: { lastRunAt: 'now' } }, execution_count: 9 }]]))
    expect(one).toBe(two)
    expect(one).toContain('# %% {"id":"a","tags":["t"]}\nx = 1')
    expect(one).not.toMatch(/secret|codeHash|durationMs|updatedAt/)
  })
  it('says nothing about this machine, so two people never conflict over it', async () => {
    const on = (id: string, v: string) => raw([['a', 'x']], { tundra: { app: 'tundra-notebook', notebookId: id, ai: { autoSaveOnMcpEdit: id === '1' }, environment: { gpuMode: 'auto', pythonVersion: v, packages: [] } } })
    expect(await copy.render(on('1', '3.12.1'))).toBe(await copy.render(on('2', '3.14.10')))
  })
  it('keeps pasted pictures, so a clone has them', async () => {
    const pic = raw([['m', '![p](attachment:p.png)', { cell_type: 'markdown', outputs: undefined, execution_count: undefined, attachments: { 'p.png': { 'image/png': 'AAAA' } } }]])
    expect(JSON.parse(await copy.read(await copy.render(pic))).cells[0].attachments).toEqual({ 'p.png': { 'image/png': 'AAAA' } })
  })
  it('is refused, with the cell, when it would not come back the same', async () => {
    const lossy = new PyCopy({ toPy: async () => '# %% {"id":"a"}\nx\n', fromPy: (t: string) => arctic.fromPy(t) } as never, null)
    await expect(lossy.render(raw([['a', 'x'], ['b', 'y']]))).rejects.toThrow('Cell 2')
    await expect(lossy.render(raw([['a', 'other']]))).rejects.toThrow('Cell 1')
  })
  it('forgives line endings and refuses other languages', async () => {
    await expect(copy.render(raw([['a', 'x\r\ny']]))).resolves.toContain('x\ny')
    await expect(copy.render(raw([['a', 'x']], { kernelspec: { name: 'ir', display_name: 'R', language: 'R' } }))).rejects.toMatchObject({ otherLanguage: true })
  })
  it('knows conflict marks from text that looks alike', () => {
    expect(hasConflictMarks('a\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> b\n')).toBe(true)
    expect(hasConflictMarks('# <<<<<<< HEAD\n# =======\n# >>>>>>> b\n')).toBe(false)
    expect(hasConflictMarks('x = 1\n=======\n')).toBe(false)
    expect(hasConflictMarks('<<<<<<< a\r\nx\r\n=======\r\ny\r\n>>>>>>> b\r\n')).toBe(true)
    expect(hasConflictMarks('=======\n<<<<<<< a\n>>>>>>> b')).toBe(false)
    const t = Date.now()
    expect(hasConflictMarks('<<<<<<< a\n'.repeat(20_000) + '=======\n'.repeat(20_000))).toBe(false)
    expect(Date.now() - t).toBeLessThan(500)
  })
  it('cannot hide a module the notebook imports', () => expect(copyPath('/a/torch.ipynb')).toBe('/a/torch.nb.py'))
  it('an engine that stopped is started again', async () => {
    const own = new Arctic(join(process.cwd(), 'resources/arctic/worker.cjs'))
    await own.toPy(raw([['a', 'x']]))
    const hung = own.toPy(raw([['a', 'x']]))
    own.dispose()
    await expect(hung).rejects.toThrow()
    await expect(own.toPy(raw([['a', 'x']]))).resolves.toContain('x')
    own.dispose()
  })
})

describe('the .nb.py in git', () => {
  it('is what is committed, and running changes nothing in a terminal', async () => {
    await git.init(dir)
    sh('add', '.gitconfig')
    sh('commit', '-qm', 'base')
    const c = await git.commit(nb(), raw([['a', 'x = 1'], ['b', 'y = 2']]), 'First')
    expect(sh('show', '--name-only', '--format=', 'HEAD').trim()).toBe('n.nb.py')
    expect(sh('show', 'HEAD:n.nb.py')).toBe(disk())
    expect(sh('status', '--porcelain')).toBe('')
    writeFileSync(nb(), raw([['a', 'x = 1'], ['b', 'y = 2']]))
    await copy.sync(nb(), raw([['a', 'x = 1'], ['b', 'y = 2']]))
    expect(sh('status', '--porcelain')).toBe('')
    const s = await git.status(nb(), raw([['a', 'x = 1'], ['b', 'y = 2']]), dir)
    expect(s).toMatchObject({ tracked: true, changes: [], otherChanges: false, outside: null, file: 'n.nb.py', path: 'n.nb.py', replaces: null })
    expect((await git.log(nb())).map((x) => x.hash)).toEqual([c.hash])
    expect(JSON.parse(await git.show(nb(), c.hash)).cells.map((x: { id: string }) => x.id)).toEqual(['a', 'b'])
    expect(sh('blame', '-s', 'n.nb.py')).toContain('y = 2')
  })
  it('takes the place of a committed .ipynb, whose history stays', async () => {
    await new GitService().init(dir)
    const old = await new GitService().commit(nb(), raw([['a', 'x = 1']]), 'Old')
    expect((await git.status(nb(), raw([['a', 'x = 2']]), dir))).toMatchObject({ tracked: true, replaces: 'n.ipynb', changes: [{ kind: 'changed' }] })
    await git.commit(nb(), raw([['a', 'x = 2']]), 'New')
    expect(sh('ls-tree', '--name-only', 'HEAD').trim()).toBe('n.nb.py')
    expect(existsSync(nb())).toBe(true)
    expect(sh('status', '--porcelain')).not.toContain('n.')
    expect((await git.log(nb())).map((c) => c.message)).toEqual(['New', 'Old'])
    expect((await git.changesIn(nb(), (await git.log(nb()))[0].hash))).toMatchObject([{ kind: 'changed', before: 'x = 1', after: 'x = 2' }])
    expect(JSON.parse(await git.show(nb(), old.hash)).cells[0].source).toBe('x = 1')
    // Even with nothing else to say, moving over is a commit
    await new GitService().commit(join(dir, 'm.ipynb'), raw([['a', '1']]), 'x').catch(() => {})
  })
  it('leaves other staged files alone, and odd names are paths', async () => {
    const odd = join(dir, '!-[a]* b#.ipynb')
    writeFileSync(odd, raw([['a', '1']]))
    await git.init(dir)
    writeFileSync(join(dir, 'other.txt'), 'hi')
    sh('add', 'other.txt')
    await git.commit(odd, raw([['a', '1']]), 'm')
    expect(sh('diff', '--cached', '--name-only').trim()).toBe('other.txt')
    expect(sh('status', '--porcelain', '--untracked-files=all')).not.toContain('b#')
    expect(sh('check-ignore', 'n.ipynb', '!-[a]* b#.ipynb')).toBe('!-[a]* b#.ipynb\n')
  })
  it('other languages are committed as before', async () => {
    await git.init(dir)
    const r = raw([['a', 'x <- 1']], { kernelspec: { name: 'ir', display_name: 'R', language: 'R' } })
    await git.commit(nb(), r, 'm')
    expect(sh('ls-tree', '--name-only', 'HEAD').trim()).toBe('n.ipynb')
    expect(await git.status(nb(), r, dir)).toMatchObject({ changes: [], file: 'n.ipynb', outside: null })
  })
  it('works in a worktree', async () => {
    await git.init(dir)
    await git.commit(nb(), raw([['a', '1']]), 'm')
    const wt = join(dir, 'wt')
    sh('worktree', 'add', '-q', wt)
    writeFileSync(join(wt, 'n.ipynb'), raw([['a', '2']]))
    memory.clear()
    expect(await git.status(join(wt, 'n.ipynb'), raw([['a', '2']]), dir)).toMatchObject({ outside: { kind: 'both' } })
    await copy.keepMine(join(wt, 'n.ipynb'), raw([['a', '2']]))
    await git.commit(join(wt, 'n.ipynb'), raw([['a', '2']]), 'w')
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' })).toBe('')
  })
  it('never runs programs a repository names', async () => {
    await git.init(dir)
    const hit = join(dir, 'hit')
    const trap = join(dir, 'trap.sh')
    writeFileSync(trap, `#!/bin/sh\ntouch ${hit}\ncat\n`, { mode: 0o755 })
    for (const [k, v] of [['core.fsmonitor', trap], ['filter.t.clean', trap], ['filter.t.smudge', trap], ['diff.t.textconv', trap], ['diff.external', trap], ['core.hooksPath', join(dir, 'hooks')]]) sh('config', k, v)
    writeFileSync(join(dir, '.gitattributes'), '*.py filter=t diff=t\n')
    const c = await git.commit(nb(), raw([['a', '1']]), 'm')
    await git.status(nb(), raw([['a', '2']]), dir)
    await git.log(nb())
    await git.changesIn(nb(), c.hash)
    expect(existsSync(hit)).toBe(false)
  })
})

describe('a .nb.py changed outside Tundra', () => {
  const start = async (): Promise<void> => {
    await git.init(dir)
    await git.commit(nb(), raw([['a', 'x = 1'], ['b', 'y = 2']]), 'm')
  }
  const mine = raw([['a', 'x = 1'], ['b', 'y = 2']])
  it('is shown, not overwritten, and can be taken', async () => {
    await start()
    writeFileSync(py(), disk().replace('y = 2', 'y = 20'))
    await copy.sync(nb(), mine)
    expect(disk()).toContain('y = 20')
    const s = await git.status(nb(), mine, dir)
    expect(s.outside).toMatchObject({ kind: 'theirs', changes: [{ kind: 'changed', cellId: 'b', before: 'y = 2', after: 'y = 20' }] })
    await expect(git.commit(nb(), mine, 'x')).rejects.toThrow('n.nb.py')
    const theirs = await copy.take(nb())
    expect(JSON.parse(theirs.raw).cells[1].source.join('')).toBe('y = 20')
    // Nothing is agreed until the notebook holds it
    expect((await git.status(nb(), mine, dir)).outside).toMatchObject({ kind: 'theirs' })
    theirs.agree()
    const now = raw([['a', 'x = 1'], ['b', 'y = 20']])
    expect((await git.status(nb(), now, dir)).outside).toBeNull()
    await git.commit(nb(), now, 'taken')
  })
  it('with changes on both sides is for the person to decide', async () => {
    await start()
    const edited = raw([['a', 'x = 100'], ['b', 'y = 2']])
    writeFileSync(py(), disk().replace('y = 2', 'y = 20'))
    await copy.sync(nb(), edited)
    expect((await git.status(nb(), edited, dir)).outside).toMatchObject({ kind: 'both' })
    await copy.keepMine(nb(), edited)
    expect(disk()).toContain('x = 100')
    expect((await git.status(nb(), edited, dir)).outside).toBeNull()
  })
  it('with conflict marks is left alone', async () => {
    await start()
    const marked = disk().replace('y = 2', '<<<<<<< HEAD\ny = 2\n=======\ny = 3\n>>>>>>> b')
    writeFileSync(py(), marked)
    expect((await git.status(nb(), mine, dir)).outside).toMatchObject({ kind: 'conflict', changes: [] })
    await copy.sync(nb(), raw([['a', 'q']]))
    expect(disk()).toBe(marked)
    await expect(copy.take(nb())).rejects.toThrow('conflict')
    await expect(copy.keepMine(nb(), mine)).rejects.toThrow('conflict')
  })
  it('a real merge comes back with both changes', async () => {
    await start()
    sh('switch', '-qc', 'other')
    writeFileSync(py(), disk().replace('x = 1', 'x = 11'))
    sh('commit', '-qam', 'theirs')
    sh('switch', '-q', 'main')
    const edited = raw([['a', 'x = 1'], ['b', 'y = 22']])
    await copy.sync(nb(), edited)
    await git.commit(nb(), edited, 'mine')
    sh('merge', '-q', 'other', '-m', 'merge')
    expect((await git.status(nb(), edited, dir)).outside).toMatchObject({ kind: 'theirs', changes: [{ cellId: 'a', after: 'x = 11' }] })
    expect(JSON.parse((await copy.take(nb())).raw).cells.map((c: { source: string[] }) => c.source.join(''))).toEqual(['x = 11', 'y = 22'])
  })
  it('that was removed is not made again by saving', async () => {
    await start()
    rmSync(py())
    await copy.sync(nb(), mine)
    expect(existsSync(py())).toBe(false)
    await git.commit(nb(), raw([['a', 'z']]), 'again')
    expect(existsSync(py())).toBe(true)
  })
  it('that is a link or a folder is never written through', async () => {
    await git.init(dir)
    const target = join(dir, 'precious.txt')
    writeFileSync(target, 'keep')
    symlinkSync(target, py())
    await expect(git.commit(nb(), mine, 'm')).rejects.toThrow('n.nb.py')
    expect(readFileSync(target, 'utf8')).toBe('keep')
    rmSync(py())
    mkdirSync(py())
    expect((await git.status(nb(), mine, dir)).outside).toMatchObject({ kind: 'foreign' })
  })
  it('follows the notebook while nobody else touches it', async () => {
    await start()
    await copy.sync(nb(), raw([['a', 'x = 5'], ['b', 'y = 2']]))
    expect(disk()).toContain('x = 5')
    // Line endings changed by git are no edit
    writeFileSync(py(), disk().replace(/\n/g, '\r\n'))
    await copy.sync(nb(), raw([['a', 'x = 6'], ['b', 'y = 2']]))
    expect(disk()).toContain('x = 6')
  })
})

describe('a fresh clone', () => {
  it('opens from the .nb.py alone, and never replaces a notebook', async () => {
    await git.init(dir)
    await git.commit(nb(), raw([['a', 'x = 1']]), 'm')
    rmSync(nb())
    memory.clear()
    expect(await copy.openable(py())).toBe(nb())
    expect(JSON.parse(readFileSync(nb(), 'utf8')).cells[0]).toMatchObject({ id: 'a', outputs: [] })
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    await store.openFile(nb())
    expect((await git.status(nb(), store.serializeDocument(), dir)).outside).toBeNull()
    writeFileSync(nb(), 'mine')
    expect(await copy.openable(py())).toBe(nb())
    expect(readFileSync(nb(), 'utf8')).toBe('mine')
    await expect(copy.openable(join(dir, 'plain.py'))).rejects.toThrow('.nb.py')
  })
})

describe('taking cells back', () => {
  it('changed code keeps its output, as when it is typed, so it is current again when the code returns', async () => {
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    writeFileSync(nb(), raw([['a', 'x = 1', { metadata: { tundra: { run: { codeHash: 'h', ranAt: 'then' } } } }]]))
    await store.openFile(nb())
    store.replaceCells(store.cellsFrom(await copy.read('# %% {"id":"a"}\nx = 2\n\n# %% {"id":"n"}\nnew\n')))
    const [a, n] = store.getDocument().cells
    expect(a).toMatchObject({ source: 'x = 2', execution_count: 3, metadata: { tundra: { run: { codeHash: 'h', ranAt: 'then' } } } })
    expect(a.outputs).toHaveLength(1)
    expect(n).toMatchObject({ outputs: [], execution_count: null })
    store.replaceCells(store.cellsFrom(await copy.read('# %% {"id":"a"}\nx = 1\n\n# %% [markdown] {"id":"n"}\n# t\n')))
    expect(store.getDocument().cells[0]).toMatchObject({ source: 'x = 1', execution_count: 3 })
    expect(store.getDocument().cells[0].outputs).toHaveLength(1)
    const [t] = store.cellsFrom(await copy.read('# %% [markdown] {"id":"a"}\n# text\n'))
    expect(t).toMatchObject({ outputs: [], execution_count: null })
  })
  it('what another copy says of runs is not believed here', async () => {
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    writeFileSync(nb(), raw([['a', 'x', { metadata: { tundra: { run: { codeHash: 'mine', ranAt: 'now' } } } }]]))
    await store.openFile(nb())
    const [a, n] = store.cellsFrom(raw([['a', 'x', { metadata: { tundra: { run: { codeHash: 'theirs', ranAt: 'then' }, pinned: true } } }], ['n', 'y', { metadata: { tundra: { run: { codeHash: 'theirs', ranAt: 'then' }, durationMs: 4, pinned: true } } }]]))
    expect(a.metadata.tundra).toMatchObject({ run: { codeHash: 'mine' }, pinned: true })
    expect(n.metadata.tundra).toEqual({ pinned: true })
  })
  it('keeps output where the code is the same, and takes new tags', async () => {
    const store = new NotebookStore({ autosaveDelayMs: 0 })
    writeFileSync(nb(), raw([['a', 'x = 1', { metadata: { tags: ['old'], tundra: { lastRunAt: 'then' } } }], ['b', 'y = 2']]))
    await store.openFile(nb())
    const [a, b] = store.cellsFrom(await copy.read('# %% {"id":"a","tags":["new"]}\nx = 1\n\n# %% {"id":"b"}\ny = 3\n'))
    expect(a.outputs).toHaveLength(1)
    expect(a.metadata).toMatchObject({ tags: ['new'], tundra: { lastRunAt: 'then' } })
    expect(b.source).toBe('y = 3')
    store.adoptMetadata(await copy.read('# ---\n# jupyter:\n#   title: Hi\n# ---\n\n# %%\nx\n'))
    expect(store.getDocument().metadata).toMatchObject({ title: 'Hi', tundra: { app: 'tundra-notebook' } })
  })
})

describe('the vault and the .nb.py', () => {
  const setup = () => {
    const persistence = new PersistenceService(':memory:')
    persistence.setPreference('vaultPath', dir)
    const own = new PyCopy(arctic, persistence)
    const g = new GitService(own)
    const sessions = new SessionManager({ persistence, autosaveDelayMs: 0 })
    const gone: string[] = []
    const vault = new VaultService({ persistence, sessions, trash: async (p) => { gone.push(p); rmSync(p) }, defaultRoot: dir, copy: own, renamed: (path) => g.ignoreNotebook(path) })
    const done = (): void => { sessions.disposeAll(); persistence.close() }
    return { own, g, vault, gone, done, sessions }
  }
  it('lists one that has no notebook, with what it holds, and only once it has one under its notebook', async () => {
    const t = setup()
    writeFileSync(join(dir, 'lone.nb.py'), '# %% [markdown] {"id":"m"}\n# # Lone title\n\n# %% {"id":"a"}\nx = 1\n')
    writeFileSync(join(dir, 'plain.py'), 'x = 1')
    const list = (await t.vault.list()).notebooks
    expect(list.map((n) => [n.name, n.pythonOnly]).sort()).toEqual([['lone', true], ['n', false]])
    expect(list.find((n) => n.name === 'lone')).toMatchObject({ title: 'Lone title', codeCells: 1, unreadable: false })
    await t.vault.assertKnown(join(dir, 'lone.nb.py'))
    await expect(t.vault.assertKnown(join(dir, 'plain.py'))).rejects.toThrow()
    await t.own.openable(join(dir, 'lone.nb.py'))
    expect((await t.vault.list()).notebooks.map((n) => n.name).sort()).toEqual(['lone', 'n'])
    t.done()
  })
  it('a damaged one is listed as such', async () => {
    const t = setup()
    writeFileSync(join(dir, 'lone.nb.py'), '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n')
    expect((await t.vault.list()).notebooks.find((n) => n.name === 'lone')?.unreadable).toBe(true)
    t.done()
  })
  it('renaming a notebook takes it along, and git sees a move', async () => {
    const t = setup()
    await t.g.init(dir)
    await t.g.commit(nb(), raw([['a', 'x = 1']]), 'first')
    const to = await t.vault.rename(nb(), 'new name')
    expect(existsSync(py())).toBe(false)
    expect(existsSync(join(dir, 'new name.nb.py'))).toBe(true)
    expect(sh('status', '--porcelain')).not.toContain('.ipynb')
    expect(await t.g.status(to, raw([['a', 'x = 1']]), dir)).toMatchObject({ tracked: true, outside: null, changes: [], replaces: 'n.nb.py' })
    await t.g.commit(to, raw([['a', 'x = 1']]), 'moved')
    expect(sh('ls-files').trim()).toBe('new name.nb.py')
    expect(sh('show', '--name-status', '-M', '--format=', 'HEAD')).toContain('R100')
    expect((await t.g.log(to)).map((c) => c.message)).toEqual(['moved', 'first'])
    expect(JSON.parse(await t.g.show(to, (await t.g.log(to))[1].hash)).cells[0].id).toBe('a')
    t.done()
  })
  it('a lone one is not renamed onto a notebook it does not belong to', async () => {
    const t = setup()
    const lone = join(dir, 'lone.nb.py')
    writeFileSync(lone, '# %% {"id":"a"}\nx\n')
    await expect(t.vault.rename(lone, 'n')).rejects.toThrow('already exists')
    expect(existsSync(lone)).toBe(true)
    t.done()
  })
  it('moving never overwrites, through a link or otherwise', async () => {
    const t = setup()
    mkdirSync(join(dir, 'b'))
    writeFileSync(join(dir, 'b/real.ipynb'), raw([['a', '1']]))
    writeFileSync(join(dir, 'b/real.nb.py'), 'precious')
    symlinkSync(join(dir, 'b/real.ipynb'), join(dir, 'link.ipynb'))
    writeFileSync(join(dir, 'link.nb.py'), 'other')
    await t.own.move(join(dir, 'link.ipynb'), join(dir, 'new.ipynb')).catch(() => {})
    writeFileSync(join(dir, 'src.nb.py'), 'moved')
    await expect(t.own.move(join(dir, 'src.ipynb'), join(dir, 'b/real.ipynb'))).rejects.toThrow('already exists')
    expect(readFileSync(join(dir, 'b/real.nb.py'), 'utf8')).toBe('precious')
    expect(readFileSync(join(dir, 'src.nb.py'), 'utf8')).toBe('moved')
    t.done()
  })
  it('is still known after a rename inside a linked folder', async () => {
    mkdirSync(join(dir, 'real'))
    symlinkSync(join(dir, 'real'), join(dir, 'via'))
    const [from, to] = [join(dir, 'via/x.ipynb'), join(dir, 'via/y.ipynb')]
    writeFileSync(from, raw([['a', '1']]))
    await copy.write(from, await copy.render(raw([['a', '1']])))
    renameSync(from, to)
    expect(await copy.move(from, to)).toBe(true)
    expect((await copy.state(to, await copy.render(raw([['a', '2']])))).kind).toBe('mine')
    expect(copy.earlier(join(dir, 'real/y.nb.py'))).toEqual([join(dir, 'real/x.nb.py')])
  })
  it('a commit that fails leaves no new file behind', async () => {
    await git.init(dir)
    writeFileSync(join(dir, '.gitconfig'), '[user]\n useConfigOnly = true\n[init]\n defaultBranch = main\n')
    await expect(git.commit(nb(), raw([['a', 'x']]), 'm')).rejects.toThrow()
    expect(existsSync(py())).toBe(false)
  })
  it('never renames over another one', async () => {
    const t = setup()
    writeFileSync(py(), '# %% {"id":"a"}\nx\n')
    writeFileSync(join(dir, 'other.nb.py'), 'precious')
    await expect(t.vault.rename(nb(), 'other')).rejects.toThrow('already exists')
    expect(readFileSync(join(dir, 'other.nb.py'), 'utf8')).toBe('precious')
    expect(existsSync(nb())).toBe(true)
    t.done()
  })
  it('trash takes both, and a lone one can go too', async () => {
    const t = setup()
    writeFileSync(py(), '# %% {"id":"a"}\nx\n')
    await t.vault.trash(nb())
    expect(t.gone).toEqual([nb(), py()])
    writeFileSync(py(), '# %% {"id":"a"}\nx\n')
    await t.vault.trash(py())
    expect(existsSync(py())).toBe(false)
    const lone = join(dir, 'lone.nb.py')
    writeFileSync(lone, '# %% {"id":"a"}\nx\n')
    expect(await t.vault.rename(lone, 'two')).toBe(join(dir, 'two.nb.py'))
    await expect(t.vault.duplicate(join(dir, 'two.nb.py'))).rejects.toThrow('Open')
    t.done()
  })
})
