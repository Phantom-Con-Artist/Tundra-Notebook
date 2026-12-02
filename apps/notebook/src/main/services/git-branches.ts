import { randomUUID } from 'crypto'
import { existsSync, promises as fs } from 'fs'
import { basename, join } from 'path'
import type { CellConflict, GitBranch, MergeChoices, MergePreview, SetAside } from '@shared/history'
import { GitError, HASH, type GitService, type Place } from './git-service'
import { mergeLines, mergeNotebooks, type RawNotebook } from './merge-cells'
import { cleanNotebook } from './notebook-clean'
import { copyPath, hasConflictMarks, isCopy, type PyCopy } from './py-copy'

/** A notebook that is open, saved, and may be in the repository. */
export interface OpenNotebook {
  path: string
  raw: string
}

type Choices = Record<string, MergeChoices>

interface Merged {
  preview: MergePreview
  tree: string | null
}

/** For each path in conflict: base, ours and theirs. */
type Stages = Map<string, Map<string, { mode: string; blob: string }>>

function stagesOf(entries: string[]): Stages {
  const stages: Stages = new Map()
  for (const e of entries) {
    const m = /^(\d{6}) ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(e)
    if (!m) continue
    if (!stages.has(m[4])) stages.set(m[4], new Map())
    stages.get(m[4])!.set(m[3], { mode: m[1], blob: m[2] })
  }
  return stages
}

/** Settings of the repository itself, not of the person, that make checkouts and merges run programs. */
const RUNS_PROGRAMS = /^(filter\..+\.(clean|smudge|process)|merge\..+\.driver)$/i

/**
 * Branches, merges and set-aside work. Like GitService: plumbing only, no hooks, no
 * programs a repository names. Files on disk change only through `read-tree -m -u`,
 * which refuses to touch anything that is not committed or not tracked.
 */
export class GitBranches {
  constructor(
    private readonly g: GitService,
    private readonly copy: PyCopy,
    /** Work as with a git that cannot merge in memory (before 2.38). */
    private readonly o: { oldGit?: boolean } = {}
  ) {}

  async list(file: string): Promise<GitBranch[]> {
    const { root } = await this.g.placeOrThrow(file)
    const out = await this.g.git(root, ['for-each-ref', '--format=%(refname:lstrip=2)%00%(objectname)%00%(committerdate:iso-strict)%00%(contents:subject)%00%(HEAD)%00%(worktreepath)', 'refs/heads'])
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [name, hash, at, message, head, worktree] = l.split('\0')
        return { name, hash, at, message, current: head === '*', elsewhere: worktree !== '' && head !== '*' }
      })
  }

  create(file: string, name: string): Promise<void> {
    return this.next(async () => {
      const place = await this.ready(file)
      const head = await this.headOrThrow(place)
      const clean = (await this.g.git(place.root, ['check-ref-format', '--branch', name]).catch(() => '')).trim()
      // `--branch` would also resolve shorthands such as @{-1}
      if (!name || clean !== name || name.startsWith('-') || /^(HEAD|@)$/i.test(name)) throw new Error('That name cannot be used for a branch. Avoid spaces, leading dashes, and any of ~ ^ : ? * [ \\ ..')
      if ((await this.list(file)).some((b) => b.name === name)) throw new Error(`There is already a branch named ${name}.`)
      const from = await this.g.branch(place.root)
      await this.g.git(place.root, ['update-ref', '-m', `branch: Created from ${from}`, `refs/heads/${name}`, head, ''])
      await this.g.git(place.root, ['symbolic-ref', '-m', `checkout: moving from ${from} to ${name}`, 'HEAD', `refs/heads/${name}`])
    })
  }

  switch(file: string, name: string, open: OpenNotebook[]): Promise<void> {
    return this.next(async () => {
      const place = await this.ready(file)
      const head = await this.headOrThrow(place)
      const target = await this.find(file, name)
      if (target.current) return
      await this.settleOpen(place, open)
      await this.sparesNotebooks(place, head, target.hash)
      const from = await this.g.branch(place.root)
      await this.moveFiles(place, head, target.hash)
      try {
        await this.g.git(place.root, ['symbolic-ref', '-m', `checkout: moving from ${from} to ${name}`, 'HEAD', `refs/heads/${name}`])
      } catch (err) {
        await this.moveFiles(place, target.hash, head).catch(() => {})
        throw err
      }
    })
  }

  remove(file: string, name: string): Promise<void> {
    return this.next(async () => {
      const place = await this.ready(file)
      const head = await this.headOrThrow(place)
      const target = await this.find(file, name)
      if (target.current) throw new Error('Switch to another branch first.')
      if (!(await this.isAncestor(place, target.hash, head))) throw new Error(`${name} holds work that is not merged into this branch.`)
      await this.g.git(place.root, ['update-ref', '-d', `refs/heads/${name}`, target.hash])
    })
  }

  preview(file: string, name: string, choices: Choices, open: OpenNotebook[]): Promise<MergePreview> {
    return this.next(async () => (await this.work(file, name, choices, open)).preview)
  }

  merge(file: string, name: string, choices: Choices, head: string, other: string, open: OpenNotebook[]): Promise<void> {
    return this.next(async () => {
      const place = await this.ready(file)
      const { preview, tree } = await this.work(file, name, choices, open)
      if (preview.head !== head || preview.other !== other) throw new Error('A branch changed meanwhile. Look at the merge again.')
      if (preview.kind === 'nothing') return
      if (preview.others.length) throw new Error(`${preview.others.slice(0, 3).join(', ')} conflict and are not notebooks. Merge in a terminal.`)
      if (preview.conflicts.length || !tree) throw new Error('Some cells still need you to choose.')
      const { root } = place
      const ref = (await this.g.git(root, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')).trim()
      if (!ref) throw new Error('No branch is checked out here, so there is nothing to merge into.')
      const commit =
        preview.kind === 'follow'
          ? other
          : (await this.g.git(root, ['commit-tree', tree, '-p', head, '-p', other], { input: `Merge branch '${name}'\n` })).trim()
      // First see that the files can follow; then the branch, and the files
      await this.canMove(place, head, commit)
      await this.g.git(root, ['update-ref', '-m', `merge ${name}: ${preview.kind === 'follow' ? 'Fast-forward' : 'Merge made by Tundra.'}`, ref, commit, head])
      try {
        await this.moveFiles(place, head, commit)
      } catch (err) {
        await this.g.git(root, ['update-ref', '-m', 'merge: taken back', ref, head, commit]).catch(() => {})
        throw err
      }
    })
  }

  /** Keeps the notebook's uncommitted changes as a stash, and gives back the committed notebook. */
  setAside(file: string, raw: string, message: string): Promise<{ raw: string; hash: string }> {
    return this.next(async () => {
      const place = await this.g.placeOrThrow(file)
      const { root, pyPath } = place
      const blocked = await this.g.busy(root)
      if (blocked) throw new Error(blocked)
      const head = await this.g.head(root)
      const committed = head ? await this.g.blobAt(root, head, pyPath) : null
      if (!head || committed === null) throw new Error('This notebook is not in the last commit, so there is nothing to go back to. Commit it first.')
      const mine = await this.copy.render(raw)
      if (mine === committed) throw new Error('There is nothing to set aside.')
      const state = await this.copy.state(file, mine)
      if (state.kind !== 'same' && state.kind !== 'mine' && state.kind !== 'absent') throw new Error(`${basename(pyPath)} was changed outside Tundra. Take or replace those changes first.`)
      const on = `${await this.g.branch(root)}: ${head.slice(0, 7)}`
      const said = message.replace(/\s+/g, ' ').trim() || basename(pyPath)
      const index = (await this.g.git(root, ['commit-tree', `${head}^{tree}`, '-p', head], { input: `index on ${on}\n` })).trim()
      const tree = await this.withFiles(root, head, [[pyPath, mine]])
      const work = (await this.g.git(root, ['commit-tree', tree, '-p', head, '-p', index], { input: `On ${on}: ${said}\n` })).trim()
      await this.g.git(root, ['stash', 'store', '-q', '-m', `On ${await this.g.branch(root)}: ${said}`, work])
      return { raw: await this.copy.read(committed), hash: work }
    })
  }

  async asides(file: string): Promise<SetAside[]> {
    const { root, pyPath } = await this.g.placeOrThrow(file)
    const found: SetAside[] = []
    for (const s of await this.stashes(root)) {
      const paths = await this.touched(root, s.hash)
      if (!paths.includes(pyPath)) continue
      found.push({ hash: s.hash, at: s.at, message: s.message.replace(/^(On|WIP on) [^:]*: /, ''), otherFiles: paths.length - 1 })
    }
    return found
  }

  /** The notebook with that work merged in, or the cells to choose between. The stash stays until `dropAside`. */
  async bringBack(file: string, raw: string, hash: string, choices: MergeChoices): Promise<{ raw: string | null; conflicts: CellConflict[] }> {
    const { root, pyPath } = await this.g.placeOrThrow(file)
    const stash = await this.stash(root, hash)
    const [base, theirs] = [await this.g.blobAt(root, `${stash}^1`, pyPath), await this.g.blobAt(root, stash, pyPath)]
    if (theirs === null) throw new Error('That holds nothing of this notebook.')
    const ours = JSON.parse(cleanNotebook(raw)) as RawNotebook
    const { notebook, conflicts } = await mergeNotebooks(base === null ? { cells: [] } : await this.notebook(base), ours, await this.notebook(theirs), choices, mergeLines)
    return conflicts.length ? { raw: null, conflicts } : { raw: JSON.stringify(notebook), conflicts: [] }
  }

  dropAside(file: string, hash: string): Promise<void> {
    return this.next(async () => {
      const { root, pyPath } = await this.g.placeOrThrow(file)
      const stash = await this.stash(root, hash)
      if ((await this.touched(root, stash)).some((p) => p !== pyPath)) throw new Error('That stash holds other files too, so Tundra leaves it. Drop it in a terminal.')
      const at = (await this.stashes(root)).findIndex((s) => s.hash === stash)
      if (at < 0) return
      // Git drops by place in a list, which another program may lengthen at any moment. It says what it dropped
      const said = await this.g.git(root, ['stash', 'drop', `stash@{${at}}`])
      const dropped = /\(([0-9a-f]{40,64})\)/.exec(said)?.[1]
      if (!dropped || dropped === stash) return
      const was = (await this.g.git(root, ['log', '-1', '--no-show-signature', '--format=%s', dropped, '--'])).trim()
      await this.g.git(root, ['stash', 'store', '-q', '-m', was, dropped])
      throw new Error('Another program changed the stash meanwhile. Nothing was discarded; try again.')
    })
  }

  // --------------------------------------------------------------- Merging

  private async work(file: string, name: string, choices: Choices, open: OpenNotebook[]): Promise<Merged> {
    const place = await this.ready(file)
    const { root } = place
    const head = await this.headOrThrow(place)
    const target = await this.find(file, name, true)
    const other = target.hash
    await this.settleOpen(place, open)
    await this.committed(place, head, open)
    const commits = Number((await this.g.git(root, ['rev-list', '--count', `${head}..${other}`])).trim())
    const none: MergePreview = { kind: 'nothing', head, other, commits, files: [], conflicts: [], others: [] }
    if (await this.isAncestor(place, other, head)) return { preview: none, tree: null }
    if (await this.isAncestor(place, head, other)) {
      await this.sparesNotebooks(place, head, other)
      return { preview: { ...none, kind: 'follow', files: await this.changed(root, head, other) }, tree: (await this.g.git(root, ['rev-parse', `${other}^{tree}`])).trim() }
    }

    const base = (await this.g.git(root, ['merge-base', head, other], { also: [1] })).trim().split('\n')[0] || null
    const { tree: treeLine, stages } = (await this.mergeInMemory(root, head, other)) ?? (await this.mergeInIndex(root, base, head, other))

    const both = base ? (await this.changed(root, base, head)).filter(await this.among(root, base, other)) : []
    const notebooks = new Map<string, [string | null, string, string]>()
    const others: string[] = []
    for (const [path, s] of stages) {
      const [b, o, t] = ['1', '2', '3'].map((n) => s.get(n))
      if (isCopy(path) && o && t && [b, o, t].every((x) => !x || x.mode.startsWith('100'))) {
        notebooks.set(path, [b ? await this.blob(root, b.blob) : null, await this.blob(root, o.blob), await this.blob(root, t.blob)])
      } else others.push(path)
    }
    // Lines that fit together can still be cells that do not, so cells decide wherever both sides changed a notebook
    for (const path of both.filter(isCopy)) {
      if (stages.has(path)) continue
      const [b, o, t] = [await this.g.blobAt(root, base!, path), await this.g.blobAt(root, head, path), await this.g.blobAt(root, other, path)]
      if (o !== null && t !== null) notebooks.set(path, [b, o, t])
    }

    // Moved on one side, so git put lines together. They must still be a whole notebook
    for (const path of (await this.changed(root, head, treeLine)).filter(isCopy)) {
      if (notebooks.has(path)) continue
      const [merged, theirs] = [await this.g.blobAt(root, treeLine, path), await this.g.blobAt(root, other, path)]
      if (merged === null || merged === theirs) continue
      const whole = await this.copy.read(merged).then((n) => this.copy.render(n)).catch(() => null)
      if (whole !== merged.replace(/\r\n/g, '\n')) others.push(path)
    }

    const conflicts: MergePreview['conflicts'] = []
    const resolved: Array<[string, string]> = []
    for (const [path, [b, o, t]] of notebooks) {
      const mine = Object.hasOwn(choices, path) ? choices[path] : {}
      const r = await mergeNotebooks(b === null ? { cells: [] } : await this.notebook(b), await this.notebook(o), await this.notebook(t), mine, mergeLines)
      if (r.conflicts.length) conflicts.push({ file: path, cells: r.conflicts })
      else resolved.push([path, await this.copy.render(JSON.stringify(r.notebook))])
    }
    const tree = conflicts.length || others.length ? null : await this.withFiles(root, treeLine, resolved)
    if (tree) await this.sparesNotebooks(place, head, tree)
    return {
      preview: { ...none, kind: 'merge', files: tree ? await this.changed(root, head, tree) : await this.changed(root, base ?? head, other), conflicts, others },
      tree
    }
  }

  /** Null where git cannot do this. */
  private async mergeInMemory(root: string, head: string, other: string): Promise<{ tree: string; stages: Stages } | null> {
    if (this.o.oldGit) return null
    let out: string
    try {
      out = await this.g.git(root, ['merge-tree', '--write-tree', '-z', '--no-messages', head, other], { also: [1] })
    } catch (err) {
      if (/usage|unknown|not a git command|rev-parse|valid object/i.test((err as Error).message)) return null
      throw err
    }
    const [tree, ...entries] = out.split('\0').filter(Boolean)
    if (!HASH.test(tree)) throw new Error('Git could not work out that merge.')
    return { tree, stages: stagesOf(entries) }
  }

  /** The same in an index of its own, for older gits. Moved files count as removed and added. */
  private async mergeInIndex(root: string, base: string | null, head: string, other: string): Promise<{ tree: string; stages: Stages }> {
    if (!base) throw new Error('These branches have no commit in common. Merge in a terminal.')
    const dir = (await this.g.git(root, ['rev-parse', '--absolute-git-dir'])).trim()
    const index = join(dir, `tundra-index-${randomUUID()}`)
    const temp = join(dir, `tundra-merge-${randomUUID()}`)
    const env = { GIT_INDEX_FILE: index }
    try {
      await this.g.git(root, ['read-tree', '-i', '-m', '--aggressive', base, head, other], { env })
      const stages = stagesOf((await this.g.git(root, ['ls-files', '-u', '-z'], { env })).split('\0').filter(Boolean))
      await fs.mkdir(temp)
      for (const [path, s] of [...stages]) {
        const [b, o, t] = ['1', '2', '3'].map((n) => s.get(n))
        const plain = [b, o, t].every((x) => x?.mode.startsWith('100'))
        if (!plain || isCopy(path)) {
          // Cells, or the person, decide; until then the tree holds ours
          if (o) await this.g.git(root, ['update-index', '--add', '--cacheinfo', `${o.mode},${o.blob},${path}`], { env })
          else await this.g.git(root, ['update-index', '--force-remove', '--', path], { env })
          continue
        }
        const names = ['ours', 'base', 'theirs'].map((n) => join(temp, n))
        for (const [i, x] of [o, b, t].entries()) await fs.writeFile(names[i], await this.g.bytes(root, x!.blob))
        const clean = await this.g.git(root, ['merge-file', '-q', ...names]).then(() => true, () => false)
        const mode = o!.mode === b!.mode ? t!.mode : o!.mode
        const blob = clean ? (await this.g.git(root, ['hash-object', '-w', '--no-filters', names[0]])).trim() : o!.blob
        await this.g.git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`], { env })
        if (clean) stages.delete(path)
      }
      return { tree: (await this.g.git(root, ['write-tree'], { env })).trim(), stages }
    } finally {
      await fs.rm(temp, { recursive: true, force: true })
      await fs.rm(index, { force: true })
      await fs.rm(`${index}.lock`, { force: true })
    }
  }

  private async notebook(py: string): Promise<RawNotebook> {
    if (hasConflictMarks(py)) throw new Error('One side holds merge conflict marks.')
    return JSON.parse(await this.copy.read(py)) as RawNotebook
  }

  // ----------------------------------------------------------------- Files

  /** Checks that hold for anything that moves files or branches. */
  private async ready(file: string): Promise<Place> {
    const place = await this.g.placeOrThrow(file)
    const blocked = await this.g.busy(place.root)
    if (blocked) throw new Error(`${blocked} Finish it first.`)
    const fields = (await this.g.git(place.root, ['config', '--list', '--show-scope', '--name-only', '-z', '--includes'])).split('\0')
    for (let i = 0; i + 1 < fields.length; i += 2) {
      if (/^(local|worktree)$/.test(fields[i]) && RUNS_PROGRAMS.test(fields[i + 1])) {
        throw new Error(`This repository's own settings run a program (${fields[i + 1]}). Use a terminal for this.`)
      }
    }
    return place
  }

  /** Open notebooks and their files must agree, or one would be lost to the other. */
  private async settleOpen(place: Place, open: OpenNotebook[]): Promise<void> {
    for (const o of open) {
      const at = await this.g.place(o.path).catch(() => null)
      if (at?.root !== place.root) continue
      let rendered: string
      try {
        rendered = await this.copy.render(o.raw)
      } catch (err) {
        if ((err as { otherLanguage?: boolean }).otherLanguage) continue
        throw err
      }
      const { kind } = await this.copy.state(o.path, rendered)
      if (kind === 'absent' || kind === 'same') continue
      if (kind !== 'mine') throw new Error(`${basename(copyPath(o.path))} was changed outside Tundra. Take or replace those changes first.`)
      await this.copy.sync(o.path, o.raw)
    }
  }

  private async committed(place: Place, head: string, open: OpenNotebook[]): Promise<void> {
    for (const o of open) {
      const at = await this.g.place(o.path).catch(() => null)
      if (at?.root !== place.root) continue
      const blob = await this.g.blobAt(place.root, head, at.pyPath)
      const rendered = await this.copy.render(o.raw).catch(() => null)
      if (blob !== null && rendered !== null && blob.replace(/\r\n/g, '\n') !== rendered) {
        throw new Error(`${basename(at.pyPath)} has changes that are not committed. Commit them or set them aside first.`)
      }
    }
  }

  /** A notebook on disk holds output that is nowhere else, so git must not replace or remove one. */
  private async sparesNotebooks(place: Place, from: string, to: string): Promise<void> {
    const hit = (await this.changed(place.root, from, to)).find((p) => /\.ipynb$/i.test(p) && existsSync(join(place.root, p)))
    if (hit) throw new Error(`Git tracks ${hit} on one of the sides and would replace it here, output included. Use a terminal for this.`)
  }

  private async canMove(place: Place, from: string, to: string): Promise<void> {
    const { root } = place
    await this.g.git(root, ['update-index', '-q', '--refresh'], { also: [1] })
    try {
      await this.g.git(root, ['read-tree', '--dry-run', '-m', '-u', from, to])
    } catch (err) {
      throw explainMove(err as Error)
    }
  }

  private async moveFiles(place: Place, from: string, to: string): Promise<void> {
    await this.canMove(place, from, to)
    try {
      await this.g.git(place.root, ['read-tree', '-m', '-u', from, to])
    } catch (err) {
      throw explainMove(err as Error)
    }
  }

  /** A tree like another, with some files' text replaced. */
  private async withFiles(root: string, tree: string, files: Array<[string, string]>): Promise<string> {
    if (!files.length) return (await this.g.git(root, ['rev-parse', `${tree}^{tree}`])).trim()
    const index = join((await this.g.git(root, ['rev-parse', '--absolute-git-dir'])).trim(), `tundra-index-${randomUUID()}`)
    const env = { GIT_INDEX_FILE: index }
    try {
      await this.g.git(root, ['read-tree', tree], { env })
      for (const [path, content] of files) {
        const blob = (await this.g.git(root, ['hash-object', '-w', '--no-filters', '--stdin'], { input: content })).trim()
        const mode = (await this.g.git(root, ['ls-tree', tree, '--', `:(literal,top)${path}`])).split(' ')[0]
        await this.g.git(root, ['update-index', '--add', '--cacheinfo', `${mode.startsWith('100') ? mode : '100644'},${blob},${path}`], { env })
      }
      return (await this.g.git(root, ['write-tree'], { env })).trim()
    } finally {
      await fs.rm(index, { force: true })
      await fs.rm(`${index}.lock`, { force: true })
    }
  }

  // --------------------------------------------------------------- Reading

  private async find(file: string, name: string, elsewhereIsFine = false): Promise<GitBranch> {
    let found = (await this.list(file)).find((b) => b.name === name)
    if (!found && elsewhereIsFine) {
      // A remote's branch, as last fetched: what a pull merges
      const { root } = await this.g.placeOrThrow(file)
      const line = (await this.g.git(root, ['for-each-ref', '--format=%(refname:lstrip=2)%00%(objectname)%00%(committerdate:iso-strict)%00%(contents:subject)', `refs/remotes/${name}`])).trim()
      const [ref, hash, at, message] = line.split('\0')
      if (ref === name && hash) found = { name, hash, at, message, current: false, elsewhere: false }
    }
    if (!found) throw new Error('There is no branch with that name.')
    if (found.elsewhere && !elsewhereIsFine) throw new Error(`${name} is in use in another folder.`)
    return found
  }

  private async headOrThrow(place: Place): Promise<string> {
    const head = await this.g.head(place.root)
    if (!head) throw new Error('Make a first commit before using branches.')
    return head
  }

  private async isAncestor(place: Place, a: string, b: string): Promise<boolean> {
    return this.g.git(place.root, ['merge-base', '--is-ancestor', a, b]).then(() => true, () => false)
  }

  private blob(root: string, hash: string): Promise<string> {
    return this.g.git(root, ['cat-file', 'blob', hash])
  }

  private async changed(root: string, from: string, to: string): Promise<string[]> {
    return (await this.g.git(root, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', '--no-ext-diff', from, to])).split('\0').filter(Boolean)
  }

  private async among(root: string, from: string, to: string): Promise<(path: string) => boolean> {
    const set = new Set(await this.changed(root, from, to))
    return (path) => set.has(path)
  }

  private touched(root: string, stash: string): Promise<string[]> {
    return this.changed(root, `${stash}^1`, stash)
  }

  private async stashes(root: string): Promise<Array<{ hash: string; message: string; at: string }>> {
    if (!(await this.g.git(root, ['rev-parse', '--verify', '--quiet', 'refs/stash']).catch(() => ''))) return []
    const out = await this.g.git(root, ['log', '-g', '-z', '--no-show-signature', '--format=%H%x00%gs%x00%aI', 'refs/stash', '--'])
    const f = out.split('\0')
    return Array.from({ length: Math.floor(f.length / 3) }, (_, i) => ({ hash: f[i * 3].trim(), message: f[i * 3 + 1], at: f[i * 3 + 2] }))
  }

  private async stash(root: string, hash: string): Promise<string> {
    if (!HASH.test(hash) || !(await this.stashes(root)).some((s) => s.hash === hash)) throw new Error('That is no longer set aside.')
    return hash
  }

  private next<T>(task: () => Promise<T>): Promise<T> {
    return this.g.exclusive(task)
  }
}

function explainMove(err: Error): Error {
  if (!(err instanceof GitError)) return err
  const name = /[Ee]ntry '([^']+)'/.exec(err.message)?.[1] ?? /(?:file|path) '([^']+)'/.exec(err.message)?.[1] ?? /^\s+(\S.*)$/m.exec(err.message)?.[1]
  if (/not uptodate|would be overwritten by merge|overlaps/i.test(err.message) && !/untracked/i.test(err.message)) {
    return new Error(`${name ?? 'A file'} has changes that are not committed. Commit them or set them aside first.`)
  }
  if (/untracked/i.test(err.message)) return new Error(`${name ?? 'A file'} is not in git here and would be replaced. Move it away first.`)
  return err
}
