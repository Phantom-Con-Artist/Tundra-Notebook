import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Arctic } from '../src/main/services/arctic'
import { GitBranches } from '../src/main/services/git-branches'
import { GitService } from '../src/main/services/git-service'
import { PyCopy } from '../src/main/services/py-copy'

const arctic = new Arctic(join(process.cwd(), 'resources/arctic/worker.cjs'))
let dir: string
let home: string | undefined
let copy: PyCopy
let git: GitService
let br: GitBranches
const nb = (): string => join(dir, 'n.ipynb')
const py = (): string => join(dir, 'n.nb.py')
const disk = (): string => readFileSync(py(), 'utf8')
const sh = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const raw = (...cells: string[]): string =>
  JSON.stringify({ cells: cells.map((c) => ({ id: c.split('=')[0], cell_type: 'code', metadata: {}, source: c.split('=').slice(1).join('='), execution_count: 1, outputs: [] })), metadata: { tundra: { app: 'tundra-notebook' } }, nbformat: 4, nbformat_minor: 5 })
const cellsIn = async (): Promise<string[]> => JSON.parse(await copy.read(disk())).cells.map((c: { id: string; source: string[] }) => `${c.id}=${c.source.join('')}`)
const open = (r: string) => [{ path: nb(), raw: r }]
const commit = async (r: string, m = 'm'): Promise<void> => {
  writeFileSync(nb(), r)
  await copy.sync(nb(), r)
  await git.commit(nb(), r, m)
}
const START = raw('a=1', 'b=2', 'c=3')

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tundra-br-'))
  home = process.env.HOME
  process.env.HOME = dir
  writeFileSync(join(dir, '.gitconfig'), '[user]\n name = T\n email = t@example.com\n[init]\n defaultBranch = main\n')
  const memory = new Map<string, unknown>()
  copy = new PyCopy(arctic, { getPreference: (k, f) => (memory.has(k) ? (memory.get(k) as typeof f) : f), setPreference: (k, v) => void memory.set(k, v) })
  git = new GitService(copy)
  br = new GitBranches(git, copy)
  writeFileSync(nb(), START)
  await git.init(dir)
  await commit(START, 'start')
})
afterEach(() => {
  process.env.HOME = home
  rmSync(dir, { recursive: true, force: true })
})
afterAll(() => arctic.dispose())
/** Takes what git put on disk, as the app does after a switch. */
const adopt = async (): Promise<string> => {
  const t = await copy.take(nb())
  t.agree()
  return t.raw
}

describe('branches', () => {
  it('are made, listed and switched, and the notebook file follows', async () => {
    await br.create(nb(), 'try-it')
    expect(sh('branch', '--show-current').trim()).toBe('try-it')
    const two = raw('a=1', 'b=22', 'c=3')
    await commit(two, 'two')
    expect((await br.list(nb())).map((b) => [b.name, b.current])).toEqual([['main', false], ['try-it', true]])
    await br.switch(nb(), 'main', open(two))
    expect(await cellsIn()).toEqual(['a=1', 'b=2', 'c=3'])
    expect((await git.status(nb(), two, dir)).outside).toMatchObject({ kind: 'theirs' })
    const r = await adopt()
    await br.switch(nb(), 'try-it', open(r))
    expect(await cellsIn()).toEqual(['a=1', 'b=22', 'c=3'])
    expect(sh('status', '--porcelain', 'n.nb.py')).toBe('')
    expect(sh('reflog', '-1', '--format=%gs').trim()).toBe('checkout: moving from main to try-it')
  })
  it('names that are options, patterns or taken are refused', async () => {
    for (const bad of ['-D', '--orphan', 'a..b', 'x y', 'main', '', 'a~1', 'refs/../x', '@', 'HEAD']) await expect(br.create(nb(), bad), bad).rejects.toThrow()
    for (const bad of ['-f', '--detach', 'nope', 'HEAD~1', '@{-1}']) await expect(br.switch(nb(), bad, open(START)), bad).rejects.toThrow()
    expect(sh('branch', '--show-current').trim()).toBe('main')
  })
  it('never lose work that is not committed', async () => {
    await br.create(nb(), 'other')
    await commit(raw('a=1', 'b=other', 'c=3'))
    await br.switch(nb(), 'main', open(raw('a=1', 'b=other', 'c=3')))
    await adopt()
    const edited = raw('a=1', 'b=mine', 'c=3')
    await expect(br.switch(nb(), 'other', open(edited))).rejects.toThrow('not committed')
    expect(sh('branch', '--show-current').trim()).toBe('main')
    expect(disk()).toContain('mine')
    writeFileSync(join(dir, 'other.txt'), 'untracked')
    sh('switch', '-qc', 'withfile')
    sh('add', 'other.txt')
    sh('commit', '-qm', 'f', 'other.txt')
    sh('switch', '-q', 'main')
    writeFileSync(join(dir, 'other.txt'), 'precious')
    await expect(br.switch(nb(), 'withfile', open(edited))).rejects.toThrow('other.txt')
    expect(readFileSync(join(dir, 'other.txt'), 'utf8')).toBe('precious')
  })
  it('never take a notebook with its output off the disk', async () => {
    await br.create(nb(), 'next')
    sh('switch', '-q', 'main')
    sh('switch', '-qc', 'old')
    sh('add', '-f', 'n.ipynb')
    sh('commit', '-qm', 'tracked ipynb')
    await expect(br.switch(nb(), 'main', open(START))).rejects.toThrow('n.ipynb')
    expect(existsSync(nb())).toBe(true)
  })
  it('are refused where the file holds changes from outside, a merge is open, or programs are named', async () => {
    await br.create(nb(), 'x')
    writeFileSync(py(), disk().replace('b', 'zz'))
    await expect(br.switch(nb(), 'main', open(START))).rejects.toThrow('outside')
    sh('checkout', '-q', '--', 'n.nb.py')
    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), sh('rev-parse', 'HEAD'))
    await expect(br.switch(nb(), 'main', open(START))).rejects.toThrow('merge')
    rmSync(join(dir, '.git', 'MERGE_HEAD'))
    for (const key of ['filter.t.smudge', 'filter.t.process', 'merge.d.driver']) {
      sh('config', key, 'touch hit')
      await expect(br.switch(nb(), 'main', open(START)), key).rejects.toThrow(key)
      await expect(br.preview(nb(), 'main', {}, open(START)), key).rejects.toThrow(key)
      sh('config', '--unset', key)
    }
    writeFileSync(join(dir, 'inc'), '[filter "i"]\n clean = touch hit\n')
    sh('config', 'include.path', '../inc')
    await expect(br.switch(nb(), 'main', open(START))).rejects.toThrow('filter.i.clean')
    expect(existsSync(join(dir, 'hit'))).toBe(false)
  })
  it('a repository that claims a folder above its own is no repository of this notebook', async () => {
    const inner = join(dir, 'inner')
    execFileSync('mkdir', ['-p', inner])
    execFileSync('git', ['init', '-q'], { cwd: inner })
    execFileSync('git', ['config', 'core.worktree', '../..'], { cwd: inner })
    writeFileSync(join(inner, 'x.ipynb'), raw('a=1'))
    writeFileSync(join(dir, 'precious.txt'), 'keep')
    const s = await git.status(join(inner, 'x.ipynb'), raw('a=1'), dir)
    expect(s.root).toBeNull()
    expect(s.blocked).toContain('outside')
    await expect(br.create(join(inner, 'x.ipynb'), 'y')).rejects.toThrow('outside')
    await expect(git.commit(join(inner, 'x.ipynb'), raw('a=1'), 'm')).rejects.toThrow('outside')
    expect(readFileSync(join(dir, 'precious.txt'), 'utf8')).toBe('keep')
  })
  it('nor with its git folder spread out next to the notebook', async () => {
    const inner = join(dir, 'bare')
    mkdirSync(inner)
    execFileSync('git', ['init', '-q'], { cwd: inner })
    for (const f of ['HEAD', 'config', 'objects', 'refs']) renameSync(join(inner, '.git', f), join(inner, f))
    rmSync(join(inner, '.git'), { recursive: true })
    writeFileSync(join(inner, '.git'), 'gitdir: .\n')
    execFileSync('git', ['config', '-f', join(inner, 'config'), 'core.worktree', '..'])
    writeFileSync(join(inner, 'x.ipynb'), raw('a=1'))
    await expect(git.place(join(inner, 'x.ipynb'))).rejects.toThrow('outside')
  })
  it('a list of ignored files that is a link is not written through', async () => {
    const exclude = join(dir, '.git/info/exclude')
    writeFileSync(join(dir, 'precious.txt'), 'keep')
    for (const link of [exclude, join(dir, '.git/info')]) {
      rmSync(join(dir, '.git/info'), { recursive: true, force: true })
      if (link === exclude) {
        mkdirSync(join(dir, '.git/info'))
        symlinkSync(join(dir, 'precious.txt'), link)
      } else {
        mkdirSync(join(dir, 'else'))
        symlinkSync(join(dir, 'else'), link)
      }
      await git.ignoreNotebook(nb()).catch(() => {})
    }
    expect(readFileSync(join(dir, 'precious.txt'), 'utf8')).toBe('keep')
    expect(existsSync(join(dir, 'else/exclude'))).toBe(false)
  })
  it('a folder cannot borrow the repository of another', async () => {
    const other = sh('rev-parse', 'HEAD')
    const borrowed = (make: (d: string) => void): string => {
      const d = mkdtempSync(join(dir, 'evil-'))
      writeFileSync(join(d, 'x.ipynb'), raw('a=1'))
      make(d)
      return join(d, 'x.ipynb')
    }
    for (const [why, make] of Object.entries<(d: string) => void>({
      file: (d) => writeFileSync(join(d, '.git'), `gitdir: ${join(dir, '.git')}\n`),
      link: (d) => symlinkSync(join(dir, '.git'), join(d, '.git')),
      commondir: (d) => {
        mkdirSync(join(d, '.git'))
        writeFileSync(join(d, '.git/HEAD'), 'ref: refs/heads/main\n')
        writeFileSync(join(d, '.git/commondir'), `${join(dir, '.git')}\n`)
      },
      'worktree of it': (d) => {
        mkdirSync(join(d, 'meta/worktrees/w'), { recursive: true })
        writeFileSync(join(d, '.git'), 'gitdir: meta/worktrees/w\n')
        writeFileSync(join(d, 'meta/worktrees/w/HEAD'), 'ref: refs/heads/main\n')
        writeFileSync(join(d, 'meta/worktrees/w/gitdir'), `${join(d, '.git')}\n`)
        writeFileSync(join(d, 'meta/worktrees/w/commondir'), `${join(dir, '.git')}\n`)
      }
    })) {
      const path = borrowed(make)
      await expect(git.place(path), why).rejects.toThrow('outside')
      expect((await git.status(path, raw('a=1'), dir)).blocked, why).toContain('outside')
      await expect(git.commit(path, raw('a=1'), 'm'), why).rejects.toThrow()
    }
    expect(sh('rev-parse', 'HEAD')).toBe(other)
  })
  it('nothing inside its git folder may lead elsewhere', async () => {
    for (const at of ['refs', 'refs/heads', 'refs/heads/deep', 'objects', 'objects/zz', 'logs', 'logs/HEAD', 'index', 'config', 'info']) {
      const d = mkdtempSync(join(dir, 'evil-'))
      execFileSync('git', ['init', '-q'], { cwd: d })
      writeFileSync(join(d, 'x.ipynb'), raw('a=1'))
      const elsewhere = mkdtempSync(join(dir, 'else-'))
      mkdirSync(join(d, '.git/logs'), { recursive: true })
      const file = at === 'index' || at === 'config' || at === 'logs/HEAD'
      if (at === 'config') renameSync(join(d, '.git/config'), join(elsewhere, 'f'))
      else {
        rmSync(join(d, '.git', at), { recursive: true, force: true })
        if (file) writeFileSync(join(elsewhere, 'f'), '')
        if (at === 'refs') mkdirSync(join(elsewhere, 'heads'))
      }
      symlinkSync(file ? join(elsewhere, 'f') : elsewhere, join(d, '.git', at))
      await expect(git.place(join(d, 'x.ipynb')), at).rejects.toThrow('outside')
    }
  })
  it('a submodule, a worktree of it, and a git folder kept apart inside are its own', async () => {
    const lib = mkdtempSync(join(dir, 'lib-'))
    const at = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    at(lib, 'init', '-q')
    at(lib, 'commit', '-q', '--allow-empty', '-m', 'lib')
    sh('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'sub')
    const tree = join(dir, 'sub-tree')
    at(join(dir, 'sub'), 'worktree', 'add', '-q', tree)
    const apart = mkdtempSync(join(dir, 'apart-'))
    at(apart, 'init', '-q', `--separate-git-dir=${join(apart, 'meta')}`)
    for (const d of [join(dir, 'sub'), tree, apart]) {
      const path = join(d, 'x.ipynb')
      writeFileSync(path, raw('a=1'))
      expect((await git.place(path))?.root).toBe(d)
      await git.commit(path, raw('a=1'), 'mine')
      expect(at(d, 'log', '-1', '--format=%s').trim()).toBe('mine')
    }
  })
  it('a name that differs only in case is the same file where the disk says so', async () => {
    // Two names of one file, as on such a disk
    const to = join(dir, 'N.ipynb')
    renameSync(nb(), to)
    await copy.move(nb(), to)
    linkSync(join(dir, 'N.nb.py'), py())
    await git.commit(to, raw('a=1', 'b=2', 'c=33'), 'renamed')
    expect(sh('ls-tree', '--name-only', 'HEAD').split('\n')).not.toContain('n.nb.py')
    // Writing it made a new file, which here parts the two
    rmSync(py())
    linkSync(join(dir, 'N.nb.py'), py())
    const first = (await git.log(to)).at(-1)!
    expect(JSON.parse(await git.show(to, first.hash)).cells).toHaveLength(3)
  })
  it('a switch that cannot finish is taken back', async () => {
    await br.create(nb(), 'x')
    await commit(raw('a=9', 'b=2', 'c=3'))
    writeFileSync(join(dir, '.git', 'HEAD.lock'), '')
    await expect(br.switch(nb(), 'main', open(raw('a=9', 'b=2', 'c=3')))).rejects.toThrow()
    rmSync(join(dir, '.git', 'HEAD.lock'))
    expect(sh('branch', '--show-current').trim()).toBe('x')
    expect(await cellsIn()).toEqual(['a=9', 'b=2', 'c=3'])
    expect(sh('status', '--porcelain', 'n.nb.py')).toBe('')
  })
  it('a commit and a switch at once never mix two branches', async () => {
    await br.create(nb(), 'x')
    const two = raw('a=9', 'b=2', 'c=3')
    await commit(two)
    const real = git.git.bind(git)
    let during: Promise<unknown> | null = null
    let seen = ''
    git.git = async (cwd, args, o) => {
      // Between the commit and the branch that gets it, as slow a moment as there can be
      if (!during && args[0] === 'commit-tree') {
        during = br.switch(nb(), 'main', open(two)).catch(() => {})
        await new Promise((r) => setTimeout(r, 500))
        seen = sh('branch', '--show-current').trim()
      }
      return real(cwd, args, o)
    }
    await git.commit(nb(), raw('a=10', 'b=2', 'c=3'), 'late')
    expect(seen).toBe('x')
    await during
    expect(sh('log', '--format=%s', 'x')).toContain('late')
    expect(sh('log', '--format=%s', 'main')).not.toContain('late')
    const here = sh('branch', '--show-current').trim()
    expect(sh('diff', '--cached', '--name-only')).toBe('')
    expect(sh('rev-parse', 'HEAD')).toBe(sh('rev-parse', here))
  })
  it('run no hook', async () => {
    const hooks = join(dir, '.git', 'hooks')
    execFileSync('mkdir', ['-p', hooks])
    for (const h of ['post-checkout', 'post-merge', 'reference-transaction', 'post-index-change', 'pre-merge-commit', 'prepare-commit-msg']) writeFileSync(join(hooks, h), `#!/bin/sh\ntouch ${join(dir, 'hit')}\n`, { mode: 0o755 })
    await br.create(nb(), 'x')
    await commit(raw('a=9', 'b=2', 'c=3'))
    await br.switch(nb(), 'main', open(raw('a=9', 'b=2', 'c=3')))
    const r = await adopt()
    const p = await br.preview(nb(), 'x', {}, open(r))
    await br.merge(nb(), 'x', {}, p.head, p.other, open(r))
    await adopt()
    await br.setAside(nb(), raw('a=5', 'b=2', 'c=3'), 'x')
    expect(existsSync(join(dir, 'hit'))).toBe(false)
  })
  it('in use elsewhere, or with work found nowhere else, stay', async () => {
    sh('worktree', 'add', '-q', '-b', 'wt', join(dir, 'wt'))
    await expect(br.switch(nb(), 'wt', open(START))).rejects.toThrow('another folder')
    await expect(br.remove(nb(), 'wt')).rejects.toThrow('another folder')
    await expect(br.remove(nb(), 'main')).rejects.toThrow()
    await br.create(nb(), 'side')
    await commit(raw('a=7', 'b=2', 'c=3'))
    await br.switch(nb(), 'main', open(raw('a=7', 'b=2', 'c=3')))
    await expect(br.remove(nb(), 'side')).rejects.toThrow('not merged')
    sh('merge', '-q', 'side')
    await br.remove(nb(), 'side')
    expect(sh('branch', '--list', 'side')).toBe('')
  })
})

describe.each([['with merge-tree', false], ['with a git before 2.38', true]])('merging a branch %s', (_name, oldGit) => {
  beforeEach(() => { br = new GitBranches(git, copy, { oldGit }) })
  const fork = async (theirs: string, ours: string | null): Promise<string> => {
    await br.create(nb(), 'side')
    await commit(theirs, 'side')
    await br.switch(nb(), 'main', open(theirs))
    let now = await adopt()
    if (ours) { now = ours; await commit(ours, 'ours') }
    return now
  }
  it('just follows when there is nothing here to merge', async () => {
    const r = await fork(raw('a=1', 'b=22', 'c=3'), null)
    const p = await br.preview(nb(), 'side', {}, open(r))
    expect(p).toMatchObject({ kind: 'follow', commits: 1, conflicts: [] })
    await br.merge(nb(), 'side', {}, p.head, p.other, open(r))
    expect(sh('rev-parse', 'HEAD')).toBe(sh('rev-parse', 'side'))
    expect(await cellsIn()).toEqual(['a=1', 'b=22', 'c=3'])
    expect(await br.preview(nb(), 'side', {}, open(await adopt()))).toMatchObject({ kind: 'nothing' })
  })
  it('puts different cells together by itself', async () => {
    const r = await fork(raw('a=1', 'b=2', 'c=33', 'd=4'), raw('a=11', 'b=2', 'c=3'))
    const p = await br.preview(nb(), 'side', {}, open(r))
    expect(p).toMatchObject({ kind: 'merge', conflicts: [], files: ['n.nb.py'] })
    await br.merge(nb(), 'side', {}, p.head, p.other, open(r))
    expect(await cellsIn()).toEqual(['a=11', 'b=2', 'c=33', 'd=4'])
    expect(sh('log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
    expect(sh('status', '--porcelain', 'n.nb.py')).toBe('')
    expect((await git.status(nb(), r, dir)).outside).toMatchObject({ kind: 'theirs' })
  })
  it('neighbouring cells, which git alone cannot merge, are no conflict', async () => {
    const r = await fork(raw('a=1', 'b=2', 'c=3', 'their=x'), raw('a=1', 'b=2', 'c=3', 'our=y'))
    expect(() => sh('merge', '-q', '--no-commit', 'side')).toThrow()
    sh('merge', '--abort')
    const p = await br.preview(nb(), 'side', {}, open(r))
    expect(p.conflicts).toEqual([])
    await br.merge(nb(), 'side', {}, p.head, p.other, open(r))
    expect(await cellsIn()).toEqual(['a=1', 'b=2', 'c=3', 'our=y', 'their=x'])
  })
  it('asks about the same line, cell by cell, and changes nothing until answered', async () => {
    const r = await fork(raw('a=1', 'b=their', 'c=33'), raw('a=1', 'b=our', 'c=3'))
    const p = await br.preview(nb(), 'side', {}, open(r))
    expect(p.conflicts).toMatchObject([{ file: 'n.nb.py', cells: [{ cellId: 'b', why: 'both', ours: 'our', theirs: 'their' }] }])
    await expect(br.merge(nb(), 'side', {}, p.head, p.other, open(r))).rejects.toThrow('choose')
    const before = sh('rev-parse', 'HEAD')
    expect(existsSync(join(dir, '.git', 'MERGE_HEAD'))).toBe(false)
    expect(disk()).not.toContain('<<<<')
    expect(sh('rev-parse', 'HEAD')).toBe(before)
    const choices = { 'n.nb.py': { b: { pick: 'both' as const } } }
    expect((await br.preview(nb(), 'side', choices, open(r))).conflicts).toEqual([])
    await br.merge(nb(), 'side', choices, p.head, p.other, open(r))
    expect(await cellsIn()).toEqual(['a=1', 'b=our\n\ntheir', 'c=33'])
  })
  it('merges other files too, but leaves their conflicts to a terminal', async () => {
    writeFileSync(join(dir, 'lib.py'), 'one\n')
    sh('add', 'lib.py')
    sh('commit', '-qm', 'lib')
    await br.create(nb(), 'side')
    writeFileSync(join(dir, 'lib.py'), 'theirs\n')
    writeFileSync(join(dir, 'new.txt'), 'new\n')
    sh('add', 'lib.py', 'new.txt')
    sh('commit', '-qm', 'side')
    await br.switch(nb(), 'main', open(START))
    await commit(raw('a=2', 'b=2', 'c=3'))
    const now = raw('a=2', 'b=2', 'c=3')
    const p = await br.preview(nb(), 'side', {}, open(now))
    expect(p).toMatchObject({ kind: 'merge', conflicts: [], others: [] })
    writeFileSync(join(dir, 'lib.py'), 'ours\n')
    sh('commit', '-qam', 'ours')
    const q = await br.preview(nb(), 'side', {}, open(now))
    expect(q.others).toEqual(['lib.py'])
    await expect(br.merge(nb(), 'side', {}, q.head, q.other, open(now))).rejects.toThrow('lib.py')
    sh('reset', '-q', '--hard', 'HEAD~1')
    await br.merge(nb(), 'side', {}, p.head, p.other, open(now))
    expect(readFileSync(join(dir, 'lib.py'), 'utf8')).toBe('theirs\n')
    expect(readFileSync(join(dir, 'new.txt'), 'utf8')).toBe('new\n')
  })
  it('a notebook moved on one side and edited on the other is merged whole, or not at all', async () => {
    const long = (a: string) => raw(`a=${a}`, ...Array.from({ length: 12 }, (_, i) => `c${i}=line ${i}`))
    await commit(long('1'), 'long')
    await br.create(nb(), 'x')
    sh('mv', 'n.nb.py', 'moved.nb.py')
    sh('commit', '-qm', 'moved')
    sh('checkout', '-q', 'main')
    await commit(long('2'), 'edited')
    const p = await br.preview(nb(), 'x', {}, open(long('2')))
    // An older git cannot follow a move, and leaves it to a terminal
    if (oldGit) return expect(p).toMatchObject({ others: ['n.nb.py'] })
    expect(p).toMatchObject({ conflicts: [], others: [] })
    // Two edits that fit as lines, but leave a cell no notebook has
    const real = copy.read.bind(copy)
    copy.read = async (py) => (py.includes('line 11') ? Promise.reject(new Error('broken')) : real(py))
    expect((await br.preview(nb(), 'x', {}, open(long('2')))).others).toEqual(['moved.nb.py'])
  })
  it('refuses over uncommitted work, or when a side moved meanwhile', async () => {
    const r = await fork(raw('a=1', 'b=2', 'c=33'), raw('a=11', 'b=2', 'c=3'))
    await expect(br.preview(nb(), 'side', {}, open(raw('a=unsaved', 'b=2', 'c=3')))).rejects.toThrow('not committed')
    const p = await br.preview(nb(), 'side', {}, open(r))
    sh('commit', '-q', '--allow-empty', '-m', 'moved')
    await expect(br.merge(nb(), 'side', {}, p.head, p.other, open(r))).rejects.toThrow('changed')
    expect(await cellsIn()).toEqual(['a=11', 'b=2', 'c=3'])
  })
  it('lines of one other file that fit together are put together', async () => {
    const lines = (a: string, z: string): string => [a, '2', '3', '4', '5', '6', '7', z, ''].join('\n')
    writeFileSync(join(dir, 'lib.py'), lines('1', '8'))
    writeFileSync(join(dir, 'bin'), Buffer.from([0, 1, 2]))
    sh('add', 'lib.py', 'bin')
    sh('commit', '-qm', 'lib')
    await br.create(nb(), 'side')
    writeFileSync(join(dir, 'lib.py'), lines('1', 'theirs'))
    sh('commit', '-qam', 'side')
    await br.switch(nb(), 'main', open(START))
    writeFileSync(join(dir, 'lib.py'), lines('ours', '8'))
    sh('rm', '-q', 'bin')
    sh('commit', '-qam', 'ours')
    const p = await br.preview(nb(), 'side', {}, open(START))
    expect(p).toMatchObject({ kind: 'merge', others: [], conflicts: [] })
    await br.merge(nb(), 'side', {}, p.head, p.other, open(START))
    expect(readFileSync(join(dir, 'lib.py'), 'utf8')).toBe(lines('ours', 'theirs'))
    expect(sh('ls-files', 'bin')).toBe('')
    expect(sh('status', '--porcelain', '--untracked-files=no')).toBe('')
  })
  it('a notebook with output in git is never merged over', async () => {
    const r = await fork(raw('a=1', 'b=2', 'c=33'), null)
    sh('switch', '-q', 'side')
    sh('add', '-f', 'n.ipynb')
    sh('commit', '-qm', 'ipynb')
    sh('rm', '-q', '--cached', 'n.ipynb')
    sh('switch', '-q', '-f', 'main')
    writeFileSync(nb(), r)
    await adopt()
    await expect(br.preview(nb(), 'side', {}, open(r))).rejects.toThrow('n.ipynb')
  })
  it('other notebooks that are open count too', async () => {
    const m = join(dir, 'm.ipynb')
    writeFileSync(m, raw('q=1'))
    await git.commit(m, raw('q=1'), 'm')
    const r = await fork(raw('a=1', 'b=2', 'c=33'), null)
    writeFileSync(join(dir, 'm.nb.py'), readFileSync(join(dir, 'm.nb.py'), 'utf8').replace('"q"', '"zz"'))
    await expect(br.preview(nb(), 'side', {}, [...open(r), { path: m, raw: raw('q=1') }])).rejects.toThrow('m.nb.py')
  })
})

describe('setting changes aside', () => {
  it('is an ordinary stash that comes back by cell', async () => {
    const edited = raw('a=1', 'b=aside', 'c=3', 'n=new')
    const { raw: back } = await br.setAside(nb(), edited, 'half done')
    expect(JSON.parse(back).cells.map((c: { source: string }) => [c.source].flat().join(''))).toEqual(['1', '2', '3'])
    expect(sh('stash', 'list')).toContain('half done')
    expect(sh('stash', 'show', '-p', '--format=', 'stash@{0}')).toContain('+aside')
    expect(sh('diff', '--cached', '--name-only')).toBe('')
    const list = await br.asides(nb())
    expect(list).toMatchObject([{ message: 'half done', otherFiles: 0 }])
    // Work went on meanwhile
    const now = raw('a=11', 'b=2', 'c=3')
    const r = await br.bringBack(nb(), now, list[0].hash, {})
    expect(r.conflicts).toEqual([])
    expect(JSON.parse(r.raw!).cells.map((c: { id: string; source: string }) => `${c.id}=${c.source}`)).toEqual(['a=11', 'b=aside', 'c=3', 'n=new'])
    // Kept until the notebook holds it
    expect(await br.asides(nb())).toHaveLength(1)
    await br.dropAside(nb(), list[0].hash)
    expect(await br.asides(nb())).toEqual([])
  })
  it('asks when it meets newer work', async () => {
    await br.setAside(nb(), raw('a=1', 'b=aside', 'c=3'), 'x')
    const [s] = await br.asides(nb())
    const r = await br.bringBack(nb(), raw('a=1', 'b=now', 'c=3'), s.hash, {})
    expect(r).toMatchObject({ raw: null, conflicts: [{ cellId: 'b', ours: 'now', theirs: 'aside' }] })
    const done = await br.bringBack(nb(), raw('a=1', 'b=now', 'c=3'), s.hash, { b: { pick: 'theirs' } })
    expect(JSON.parse(done.raw!).cells[1].source).toBe('aside')
  })
  it('a stash made meanwhile is not dropped in its place', async () => {
    await br.setAside(nb(), raw('a=1', 'b=aside', 'c=3'), 'mine')
    const [mine] = await br.asides(nb())
    const real = git.git.bind(git)
    let once = true
    git.git = async (cwd, args, o) => {
      if (once && args[0] === 'stash' && args[1] === 'drop') {
        once = false
        writeFileSync(py(), disk().replace('1', 'other'))
        sh('stash', 'push', '-qm', 'precious')
      }
      return real(cwd, args, o)
    }
    await br.dropAside(nb(), mine.hash).catch(() => {})
    expect(sh('stash', 'list')).toContain('precious')
  })
  it('drops only the one that was meant, and knows stashes from a terminal', async () => {
    writeFileSync(join(dir, 'lib.txt'), '1')
    sh('add', 'lib.txt')
    sh('commit', '-qm', 'lib')
    writeFileSync(join(dir, 'lib.txt'), '2')
    writeFileSync(py(), disk().replace(/^1$/m, 'terminal'))
    sh('stash', 'push', '-qm', 'from terminal')
    await br.setAside(nb(), raw('a=1', 'b=aside', 'c=3'), 'mine')
    writeFileSync(join(dir, 'lib.txt'), '3')
    sh('stash', 'push', '-qm', 'not a notebook', '--', 'lib.txt')
    const list = await br.asides(nb())
    expect(list.map((s) => [s.message, s.otherFiles])).toEqual([['mine', 0], ['from terminal', 1]])
    await expect(br.dropAside(nb(), list[1].hash)).rejects.toThrow('other files')
    await br.dropAside(nb(), list[0].hash)
    expect(sh('stash', 'list').trim().split('\n').map((l) => l.replace(/^.*: /, ''))).toEqual(['not a notebook', 'from terminal'])
    await expect(br.dropAside(nb(), '--all')).rejects.toThrow()
  })
  it('refuses when there is nothing to set aside, or nothing to go back to', async () => {
    await expect(br.setAside(nb(), START, 'x')).rejects.toThrow('nothing')
    const m = join(dir, 'm.ipynb')
    writeFileSync(m, raw('q=1'))
    await expect(br.setAside(m, raw('q=1'), 'x')).rejects.toThrow('commit')
  })
})
