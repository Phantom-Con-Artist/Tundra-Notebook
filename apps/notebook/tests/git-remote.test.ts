import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Arctic } from '../src/main/services/arctic'
import { GitBranches } from '../src/main/services/git-branches'
import { GitRemote } from '../src/main/services/git-remote'
import { GitService } from '../src/main/services/git-service'
import { PyCopy } from '../src/main/services/py-copy'

const arctic = new Arctic(join(process.cwd(), 'resources/arctic/worker.cjs'))
let top: string
let dir: string
let bare: string
let home: string | undefined
let copy: PyCopy
let git: GitService
let br: GitBranches
let remote: GitRemote
let memory: Map<string, unknown>
const nb = (): string => join(dir, 'n.ipynb')
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const raw = (...cells: string[]): string =>
  JSON.stringify({ cells: cells.map((c) => ({ id: c.split('=')[0], cell_type: 'code', metadata: {}, source: c.split('=').slice(1).join('='), execution_count: 1, outputs: [] })), metadata: { tundra: { app: 'tundra-notebook' } }, nbformat: 4, nbformat_minor: 5 })
const commit = async (r: string, m = 'm'): Promise<void> => {
  writeFileSync(nb(), r)
  await copy.sync(nb(), r)
  await git.commit(nb(), r, m)
}
const START = raw('a=1', 'b=2')
const trustNow = async (): Promise<void> => remote.trust(nb(), (await remote.facts(nb())).fingerprint)

beforeEach(async () => {
  top = mkdtempSync(join(tmpdir(), 'tundra-remote-'))
  dir = join(top, 'work')
  bare = join(top, 'shared.git')
  mkdirSync(dir)
  home = process.env.HOME
  process.env.HOME = top
  writeFileSync(join(top, '.gitconfig'), '[user]\n name = T\n email = t@example.com\n[init]\n defaultBranch = main\n')
  memory = new Map()
  const prefs = { getPreference: <T>(k: string, f: T): T => (memory.has(k) ? (memory.get(k) as T) : f), setPreference: (k: string, v: unknown) => void memory.set(k, v) }
  copy = new PyCopy(arctic, prefs)
  git = new GitService(copy)
  br = new GitBranches(git, copy)
  remote = new GitRemote(git, prefs)
  writeFileSync(nb(), START)
  await git.init(dir)
  await commit(START, 'start')
  sh(top, 'init', '--bare', '--quiet', bare)
})
afterEach(() => {
  process.env.HOME = home
  rmSync(top, { recursive: true, force: true })
})
afterAll(() => arctic.dispose())

describe('a repository with a remote', () => {
  it('says plainly when there is none', async () => {
    const f = await remote.facts(nb())
    expect(f).toMatchObject({ remotes: [], upstream: null, ahead: 0, behind: 0, trust: 'unknown' })
    await trustNow()
    await expect(remote.push(nb())).rejects.toThrow(/no remote/i)
  })

  it('is trusted once, by what it would run, and only then pushed to', async () => {
    sh(dir, 'remote', 'add', 'origin', bare)
    const f = await remote.facts(nb())
    expect(f.trust).toBe('unknown')
    expect(f.programs).toContain(`remote.origin.url = ${bare}`)
    // Nothing that reaches the network or runs a program before the person says yes
    await expect(remote.push(nb())).rejects.toThrow(/trust/i)
    await expect(remote.fetch(nb())).rejects.toThrow(/trust/i)
    await trustNow()
    await remote.push(nb())
    expect(sh(bare, 'rev-parse', 'main').trim()).toBe(sh(dir, 'rev-parse', 'HEAD').trim())
    expect(await remote.facts(nb())).toMatchObject({ upstream: 'origin/main', ahead: 0, behind: 0, trust: 'trusted' })
    await commit(raw('a=1', 'b=3'), 'more')
    expect((await remote.facts(nb())).ahead).toBe(1)
    await remote.forget(nb())
    expect((await remote.facts(nb())).trust).toBe('unknown')
  })

  it('asks again when what it would run has changed, and never shows a password', async () => {
    sh(dir, 'remote', 'add', 'origin', 'https://me:s3cret@example.com/x.git')
    await trustNow()
    sh(dir, 'config', 'credential.helper', '!echo hi')
    const f = await remote.facts(nb())
    expect(f.trust).toBe('changed')
    expect(f.programs).toEqual(expect.arrayContaining(['credential.helper = !echo hi', 'remote.origin.url = https://example.com/x.git']))
    expect(JSON.stringify(f)).not.toContain('s3cret')
    await expect(remote.push(nb())).rejects.toThrow(/changed/i)
    // A fingerprint seen before the change does not trust what came after it
    await expect(remote.trust(nb(), 'old')).rejects.toThrow(/changed/i)
  })

  it('lists the hooks it would run, and runs pre-push only once trusted', async () => {
    sh(dir, 'remote', 'add', 'origin', bare)
    mkdirSync(join(dir, '.git/hooks'), { recursive: true })
    const hook = join(dir, '.git/hooks/pre-push')
    writeFileSync(hook, `#!/bin/sh\necho ran > "${join(top, 'ran')}"\n`)
    chmodSync(hook, 0o755)
    const f = await remote.facts(nb())
    expect(f.programs).toContain('hook: pre-push')
    await trustNow()
    await remote.push(nb())
    expect(readFileSync(join(top, 'ran'), 'utf8')).toBe('ran\n')
    // A hook that says no stops the push, and its words reach the person
    writeFileSync(hook, '#!/bin/sh\necho "tests failed" >&2\nexit 1\n')
    await commit(raw('a=1', 'b=4'), 'more')
    // Its content is part of what was trusted
    expect((await remote.facts(nb())).trust).toBe('changed')
    await trustNow()
    await expect(remote.push(nb())).rejects.toThrow(/tests failed/)
  })

  it('fetches, counts what is behind, and pulls by merging cells', async () => {
    sh(dir, 'remote', 'add', 'origin', bare)
    await trustNow()
    await remote.push(nb())
    // Someone else pushes a change to the second cell
    const other = join(top, 'other')
    sh(top, 'clone', '--quiet', bare, other)
    const theirs = raw('a=1', 'b=20')
    const py = (await copy.render(theirs))!
    writeFileSync(join(other, 'n.nb.py'), py)
    sh(other, 'commit', '--quiet', '-am', 'theirs')
    sh(other, 'push', '--quiet', 'origin', 'main')
    // Mine changes the first
    await commit(raw('a=10', 'b=2'), 'mine')
    expect((await remote.facts(nb())).behind).toBe(0)
    const f = await remote.fetch(nb())
    expect([f.ahead, f.behind]).toEqual([1, 1])
    const open = [{ path: nb(), raw: raw('a=10', 'b=2') }]
    const preview = await br.preview(nb(), 'origin/main', {}, open)
    expect(preview).toMatchObject({ kind: 'merge', conflicts: [] })
    await br.merge(nb(), 'origin/main', {}, preview.head, preview.other, open)
    expect(sh(dir, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
    expect((await remote.facts(nb())).behind).toBe(0)
    expect(existsSync(join(dir, 'n.nb.py'))).toBe(true)
    // Both changes are in: mine to the first cell, theirs to the second
    const merged = JSON.parse(await copy.read(readFileSync(join(dir, 'n.nb.py'), 'utf8'))).cells.map((c: { source: string[] }) => c.source.join(''))
    expect(merged).toEqual(['10', '20'])
  })

  it('is refused when the remote has moved on', async () => {
    sh(dir, 'remote', 'add', 'origin', bare)
    await trustNow()
    await remote.push(nb())
    const other = join(top, 'other')
    sh(top, 'clone', '--quiet', bare, other)
    writeFileSync(join(other, 'extra.txt'), 'x')
    sh(other, 'add', 'extra.txt')
    sh(other, 'commit', '--quiet', '-m', 'theirs')
    sh(other, 'push', '--quiet', 'origin', 'main')
    await commit(raw('a=1', 'b=9'), 'mine')
    await expect(remote.push(nb())).rejects.toThrow(/pull first/i)
  })
})
