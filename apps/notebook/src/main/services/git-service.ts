import { execFile } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, lstatSync, promises as fs } from 'fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import type { CellChange, GitCommit, GitStatus } from '@shared/history'
import { assertOwn } from './git-home'
import { cellsOf, cleanNotebook, diffCells, text } from './notebook-clean'
import { copyPath, PyCopy } from './py-copy'

export { cellsOf, cleanNotebook, diffCells }

/**
 * Notebooks come from anywhere, and so do the repositories around them. Ordinary
 * git commands run programs a repository names (fsmonitor, filters, hooks, signing,
 * transports), so only plumbing is used, with each of those switched off.
 */
const SAFE = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.pager=cat',
  '-c', 'log.showSignature=false',
  '-c', 'protocol.allow=never',
  '-c', 'safe.bareRepository=explicit',
  '-c', 'gc.auto=0'
]
const TIMEOUT_MS = 15_000
const MAX_BYTES = 64 * 1024 * 1024
const MAX_COMMITS = 100
export const HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const BUSY: Array<[string, string]> = [
  ['MERGE_HEAD', 'A merge is in progress.'],
  ['CHERRY_PICK_HEAD', 'A cherry-pick is in progress.'],
  ['REVERT_HEAD', 'A revert is in progress.'],
  ['rebase-merge', 'A rebase is in progress.'],
  ['rebase-apply', 'A rebase is in progress.']
]

export class GitError extends Error {
  constructor(message: string, readonly missing = false) {
    super(message)
  }
}

export interface Place {
  root: string
  /** Paths inside the repository, with forward slashes: the notebook, and its .nb.py. */
  path: string
  pyPath: string
  /** Names the .nb.py had before its notebook was renamed. */
  earlier: string[]
}

interface Found {
  kind: 'py' | 'ipynb'
  path: string
  blob: string
  raw: string
}

/** What a commit would hold. */
interface Next {
  kind: 'py' | 'ipynb'
  path: string
  content: string
}

export class GitService {
  /** Without a copy, the .ipynb itself is committed. */
  constructor(private readonly copy: PyCopy | null = null) {}

  async status(filePath: string, raw: string, vaultRoot: string): Promise<GitStatus> {
    const none: GitStatus = { available: true, file: '', path: '', replaces: null, outside: null, root: null, initAt: null, branch: '', tracked: false, changes: [], otherChanges: false, blocked: null }
    let place: Place | null
    try {
      place = await this.place(filePath)
    } catch (err) {
      if (err instanceof GitError && err.missing) return { ...none, available: false }
      return { ...none, blocked: (err as Error).message }
    }
    if (!place) {
      const rel = relative(vaultRoot, filePath)
      const inVault = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
      return { ...none, initAt: inVault ? vaultRoot : dirname(filePath) }
    }
    const base = await this.atHead(place)
    let next: Next
    try {
      next = await this.next(place, raw)
    } catch (err) {
      return { ...none, root: place.root, branch: await this.branch(place.root), tracked: base !== null, blocked: (err as Error).message }
    }
    const now = cellsOf(cleanNotebook(raw))
    const changes = diffCells(base === null ? [] : cellsOf(base.raw), now)
    return {
      ...none,
      root: place.root,
      file: basename(next.path),
      path: next.path,
      replaces: base && next.kind === 'py' && base.path !== next.path ? basename(base.path) : null,
      branch: await this.branch(place.root),
      tracked: base !== null,
      changes,
      otherChanges:
        base !== null &&
        changes.length === 0 &&
        (base.kind === 'py' && next.kind === 'py' ? unixLines(base.blob) !== next.content : normal(base.raw) !== normal(cleanNotebook(raw))),
      outside: next.kind === 'py' && this.copy ? await this.outside(filePath, raw, next.content) : null,
      blocked: await this.busy(place.root)
    }
  }

  /** What happened to the .nb.py behind Tundra's back. */
  async outside(filePath: string, raw: string, rendered: string): Promise<GitStatus['outside']> {
    const state = await this.copy!.state(filePath, rendered)
    if (state.kind === 'absent' || state.kind === 'same' || state.kind === 'mine') return null
    if (state.kind === 'foreign' || state.kind === 'conflict') return { kind: state.kind, changes: [] }
    const theirs = await this.copy!.read(state.text).catch(() => null)
    if (theirs === null) return { kind: 'foreign', changes: [] }
    return { kind: state.kind, changes: diffCells(cellsOf(cleanNotebook(raw)), cellsOf(theirs)) }
  }

  async init(folder: string): Promise<void> {
    if (existsSync(join(folder, '.git'))) throw new Error('There is already a repository here.')
    await this.git(folder, ['init', '--quiet', '--template='])
  }

  async log(filePath: string): Promise<GitCommit[]> {
    const place = await this.place(filePath)
    if (!place || !(await this.head(place.root))) return []
    const out = await this.git(place.root, [
      'log', '-z', `-n${MAX_COMMITS}`, '--no-show-signature', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--format=%H%x00%an%x00%aI%x00%s', '--', ...[place.pyPath, place.path, ...place.earlier].map((p) => `:(literal,top)${p}`)
    ])
    // Nothing in a commit can hold a NUL, so it is the one safe separator
    const fields = out.split('\0')
    const commits: GitCommit[] = []
    for (let i = 0; i + 3 < fields.length; i += 4) {
      const [hash, author, at, message] = fields.slice(i, i + 4)
      if (HASH.test(hash.trim())) commits.push({ hash: hash.trim(), author, at, message })
    }
    return commits
  }

  /** The notebook as it was in a commit. */
  async show(filePath: string, hash: string): Promise<string> {
    const place = await this.placeOrThrow(filePath)
    if (!HASH.test(hash)) throw new Error('That is not a commit.')
    const at = await this.at(place, hash)
    if (!at) throw new Error('That commit does not hold this notebook.')
    return at.raw
  }

  /** How one commit changed the notebook. */
  async changesIn(filePath: string, hash: string): Promise<CellChange[]> {
    const after = await this.show(filePath, hash)
    const place = await this.placeOrThrow(filePath)
    const parent = await this.git(place.root, ['rev-parse', '--verify', '--quiet', `${hash}^`]).catch(() => '')
    const before = parent.trim() ? await this.show(filePath, parent.trim()).catch(() => null) : null
    return diffCells(before === null ? [] : cellsOf(before), cellsOf(after))
  }

  /** One notebook, on top of the last commit. Nothing else that is staged moves. */
  private queue: Promise<unknown> = Promise.resolve()

  /** One change at a time, commits and branches alike: each moves the tip, the index or the files. */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    const mine = this.queue.then(task)
    this.queue = mine.catch(() => {})
    return mine
  }

  commit(filePath: string, raw: string, message: string): Promise<GitCommit> {
    // eslint-disable-next-line no-control-regex
    const clean = message.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim()
    if (!clean) return Promise.reject(new Error('Write a message for this commit.'))
    return this.exclusive(() => this.commitNow(filePath, raw, clean))
  }

  private async commitNow(filePath: string, raw: string, message: string): Promise<GitCommit> {
    const place = await this.placeOrThrow(filePath)
    const blocked = await this.busy(place.root)
    if (blocked) throw new Error(`${blocked} Finish it before committing here.`)
    const { root } = place
    const next = await this.next(place, raw)
    const { path } = next
    const head = await this.head(root)
    const ref = (await this.git(root, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')).trim() || 'HEAD'
    if (next.kind === 'py') {
      const name = basename(path)
      const outside = await this.outside(filePath, raw, next.content)
      if (outside?.kind === 'foreign') throw new Error(`${name} is not a file Tundra can write or read. Move it away first.`)
      if (outside?.kind === 'conflict') throw new Error(`${name} holds merge conflict marks. Resolve them first.`)
      if (outside) throw new Error(`${name} was changed outside Tundra. Take or replace those changes first.`)
    }

    const blob = (await this.git(root, ['hash-object', '-w', '--no-filters', '--stdin'], { input: next.content })).trim()
    const mode = head ? (await this.git(root, ['ls-tree', head, '--', `:(literal,top)${path}`])).split(' ')[0] || '100644' : '100644'
    if (!mode.startsWith('100')) throw new Error('The last commit holds something other than a file at this path.')
    // The .ipynb stays on disk, and an earlier name is gone; git keeps the .nb.py in their place
    const drop: string[] = []
    if (next.kind === 'py' && head) {
      for (const p of [place.path, ...place.earlier.filter((e) => e !== path && this.gone(place, e))]) {
        if ((await this.blobAt(root, head, p)) !== null) drop.push(p)
      }
    }

    const gitDir = (await this.git(root, ['rev-parse', '--absolute-git-dir'])).trim()
    const index = join(gitDir, `tundra-index-${randomUUID()}`)
    let tree: string
    try {
      const env = { GIT_INDEX_FILE: index }
      await this.git(root, ['read-tree', head ?? '--empty'], { env })
      await this.git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`], { env })
      if (drop.length) await this.git(root, ['update-index', '--force-remove', '--', ...drop], { env })
      tree = (await this.git(root, ['write-tree'], { env })).trim()
    } finally {
      await fs.rm(index, { force: true })
      await fs.rm(`${index}.lock`, { force: true })
    }
    if (head && tree === (await this.git(root, ['rev-parse', `${head}^{tree}`])).trim()) {
      throw new Error('There is nothing to commit. Only code and text are kept, not outputs.')
    }
    const commit = (
      await this.git(root, ['commit-tree', tree, ...(head ? ['-p', head] : [])], { input: message.trim() + '\n' })
    ).trim()
    // Only now, when nothing about the commit itself can fail any more
    if (next.kind === 'py') await this.copy!.write(filePath, next.content)
    // Fails if the branch moved meanwhile, so nobody's commit is lost
    await this.git(root, ['update-ref', '-m', `commit: ${message.trim().split('\n')[0]}`, ref, commit, head ?? ''])
    await this.git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`]).then(() => (drop.length ? this.git(root, ['update-index', '--force-remove', '--', ...drop]) : '')).catch(() => {
      throw new Error('Committed, but the index is locked by another program. Run "git reset" there if status looks wrong.')
    })
    if (next.kind === 'py') await this.ignore(place)
    const [log] = await this.log(filePath)
    return log
  }

  async place(filePath: string): Promise<Place | null> {
    const real = await fs.realpath(filePath)
    const dir = dirname(real)
    let top: string
    try {
      top = (await this.git(dir, ['rev-parse', '--show-toplevel'])).trim()
    } catch (err) {
      if (err instanceof GitError && /not a git repository/i.test(err.message)) return null
      throw err
    }
    const root = await fs.realpath(top)
    const [gitDir, common] = (await this.git(dir, ['rev-parse', '--absolute-git-dir', '--git-common-dir'])).trim().split('\n')
    const claimed = (await this.git(dir, ['config', '--get-all', 'core.worktree']).catch(() => '')).trim()
    await assertOwn(root, await fs.realpath(gitDir), await fs.realpath(resolve(dir, common)), claimed !== '')
    const rel = relative(root, real)
    // A repository can claim a working folder elsewhere
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
    const path = rel.split(sep).join('/')
    const earlier = (this.copy?.earlier(copyPath(real)) ?? [])
      .map((p) => relative(root, p))
      .filter((p) => p && !p.startsWith('..') && !isAbsolute(p))
      .map((p) => p.split(sep).join('/'))
    return { root, path, pyPath: copyPath(path), earlier }
  }

  async next(place: Place, raw: string): Promise<Next> {
    const whole: Next = { kind: 'ipynb', path: place.path, content: cleanNotebook(raw) }
    if (!this.copy) return whole
    try {
      return { kind: 'py', path: place.pyPath, content: await this.copy.render(raw) }
    } catch (err) {
      if ((err as { otherLanguage?: boolean }).otherLanguage) return whole
      throw err
    }
  }

  /** A notebook that is kept as Python is not for git to list. */
  async ignoreNotebook(filePath: string): Promise<void> {
    const place = await this.place(filePath)
    if (place) await this.ignore(place)
  }

  /** Only for this clone: a shared .gitignore is the person's to write. */
  private async ignore(place: Place): Promise<void> {
    const line = `/${place.path.replace(/[\\*?[\]!#]/g, '\\$&').replace(/ +$/, (s) => '\\ '.repeat(s.length))}`
    if (/[\r\n]/.test(line)) return
    const file = (await this.git(place.root, ['rev-parse', '--git-path', 'info/exclude'])).trim()
    const path = isAbsolute(file) ? file : join(place.root, file)
    // A repository can make it, or its folder, a link to a file that is none of its own
    const [there, folder] = await Promise.all([path, dirname(path)].map((p) => fs.lstat(p).catch(() => null)))
    if ((there && !there.isFile()) || (folder && !folder.isDirectory())) return
    const now = await fs.readFile(path, 'utf8').catch(() => '')
    if (now.split(/\r?\n/).includes(line)) return
    await fs.mkdir(dirname(path), { recursive: true })
    await fs.writeFile(path, `${now}${now && !now.endsWith('\n') ? '\n' : ''}${line}\n`).catch(() => {})
  }

  async placeOrThrow(filePath: string): Promise<Place> {
    const place = await this.place(filePath)
    if (!place) throw new Error('This notebook is not in a repository.')
    return place
  }

  async head(root: string): Promise<string | null> {
    const out = (await this.git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => '')).trim()
    return HASH.test(out) ? out : null
  }

  async atHead(place: Place): Promise<Found | null> {
    const head = await this.head(place.root)
    const at = head ? await this.at(place, head).catch(() => null) : null
    try {
      return at && { ...at, raw: cleanNotebook(at.raw) }
    } catch {
      return null
    }
  }

  /** The notebook in a commit, in whichever of its two forms. */
  private async at(place: Place, hash: string): Promise<Found | null> {
    for (const path of this.copy ? [place.pyPath, ...place.earlier] : []) {
      const py = await this.blobAt(place.root, hash, path)
      // An earlier name may belong to another notebook by now
      if (py !== null && (path === place.pyPath || this.gone(place, path))) return { kind: 'py', path, blob: py, raw: await this.copy!.read(py) }
    }
    const raw = await this.blobAt(place.root, hash, place.path)
    return raw === null ? null : { kind: 'ipynb', path: place.path, blob: raw, raw }
  }

  /** An earlier name nothing has any more. Where case does not matter, the new name answers to it. */
  private gone(place: Place, earlier: string): boolean {
    const [a, b] = [earlier, place.pyPath].map((p) => lstatSync(join(place.root, p), { throwIfNoEntry: false }))
    return !a || (b !== undefined && a.dev === b.dev && a.ino === b.ino)
  }

  blobAt(root: string, hash: string, path: string): Promise<string | null> {
    return this.git(root, ['cat-file', 'blob', `${hash}:${path}`]).catch(() => null)
  }

  async branch(root: string): Promise<string> {
    const name = (await this.git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim()
    return name || `detached at ${(await this.head(root))?.slice(0, 7) ?? 'nothing'}`
  }

  async busy(root: string): Promise<string | null> {
    const dir = (await this.git(root, ['rev-parse', '--absolute-git-dir'])).trim()
    return BUSY.find(([file]) => existsSync(join(dir, file)))?.[1] ?? null
  }

  git(cwd: string, args: string[], o: { input?: string; env?: Record<string, string>; also?: number[] } = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        [...SAFE, ...args],
        {
          cwd,
          timeout: TIMEOUT_MS,
          maxBuffer: MAX_BYTES,
          windowsHide: true,
          env: { ...safeEnv(), ...o.env }
        },
        (err, stdout, stderr) => {
          if (!err || (typeof err.code === 'number' && o.also?.includes(err.code))) return resolve(stdout)
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new GitError('Git was not found.', true))
          reject(new GitError(explain(stderr) || err.message))
        }
      )
      child.stdin?.on('error', () => {})
      child.stdin?.end(o.input ?? '')
    })
  }

  /** A blob as it is, which may not be text. */
  bytes(root: string, hash: string): Promise<Buffer> {
    if (!HASH.test(hash)) return Promise.reject(new Error('That is not an object.'))
    return new Promise((resolve, reject) =>
      execFile('git', [...SAFE, 'cat-file', 'blob', hash], { cwd: root, timeout: TIMEOUT_MS, maxBuffer: MAX_BYTES, windowsHide: true, encoding: 'buffer', env: safeEnv() }, (err, out) => (err ? reject(new GitError(err.message)) : resolve(out)))
    )
  }
}

export function safeEnv(): Record<string, string | undefined> {
  // Variables of a surrounding git command would point this one elsewhere
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }
}

function explain(stderr: string): string {
  if (/tell me who you are|empty ident|unable to auto-detect email/i.test(stderr)) {
    return 'Git does not know your name yet. In a terminal, run: git config --global user.name "Your name" and git config --global user.email you@example.com'
  }
  if (/dubious ownership/i.test(stderr)) return 'This repository belongs to another user, so git will not use it.'
  return stderr.replace(/^(fatal|error): /gm, '').trim()
}

const unixLines = (s: string): string => s.replace(/\r\n/g, '\n')

/** Formatting and key order are not changes. */
function normal(raw: string): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, k === 'source' ? text(x) : sort(x)]))
        : v
  return JSON.stringify(sort(JSON.parse(raw)))
}
