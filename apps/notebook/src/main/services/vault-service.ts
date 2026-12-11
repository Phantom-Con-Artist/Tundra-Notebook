import { constants, existsSync, promises as fs } from 'fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import type { CoreLayer, VaultDraft, VaultListing, VaultNotebook } from '@shared/vault'
import { copyPath, hasConflictMarks, isCopy, type PyCopy } from './py-copy'
import type { PersistenceService } from './persistence-service'
import type { NotebookSession, SessionManager } from './session-manager'

export interface VaultServiceOptions {
  persistence: PersistenceService
  sessions: SessionManager
  trash: (path: string) => Promise<void>
  defaultRoot: string
  /** Reads and moves the .nb.py beside notebooks. */
  copy?: PyCopy
  /** A notebook that has a .nb.py got this name. */
  renamed?: (path: string) => Promise<void>
}

type Summary = Pick<
  VaultNotebook,
  'title' | 'preview' | 'codeCells' | 'textCells' | 'layers' | 'pythonVersion' | 'unreadable'
>

const SKIP = new Set(['node_modules', 'venv', 'env', '__pycache__', 'site-packages'])
const MAX_NOTEBOOKS = 2000
const MAX_DEPTH = 8
const MAX_READ = 64 * 1024 * 1024
const READ_AT_ONCE = 12
const EXT = '.ipynb'
const COPY = '.nb.py'

const extOf = (path: string): string => (isCopy(path) ? path.slice(-COPY.length) : EXT)

function text(source: unknown): string {
  if (typeof source === 'string') return source
  return Array.isArray(source) ? source.filter((s) => typeof s === 'string').join('') : ''
}

function summarize(raw: string): Summary {
  const json = JSON.parse(raw) as {
    cells?: unknown
    metadata?: { language_info?: { version?: unknown }; tundra?: { environment?: { pythonVersion?: unknown } } }
  }
  const cells = (Array.isArray(json.cells) ? json.cells : []).filter(
    (c): c is Record<string, unknown> => typeof c === 'object' && c !== null
  )
  const layers: CoreLayer[] = []
  let title = ''
  let preview = ''
  let codeCells = 0
  for (const cell of cells) {
    const source = text(cell.source)
    if (cell.cell_type !== 'code') {
      layers.push('text')
      title ||= /^#{1,6}\s+(.+)$/m.exec(source)?.[1].replace(/[*_`#]/g, '').trim() ?? ''
      continue
    }
    codeCells++
    if (preview.length < 600 && source.trim()) preview += (preview ? '\n\n' : '') + source.trim()
    const outputs = Array.isArray(cell.outputs) ? cell.outputs : []
    const failed = outputs.some((o) => (o as { output_type?: unknown })?.output_type === 'error')
    layers.push(failed ? 'error' : typeof cell.execution_count === 'number' ? 'ran' : 'unrun')
  }
  const version =
    json.metadata?.tundra?.environment?.pythonVersion ?? json.metadata?.language_info?.version
  return {
    title,
    preview: preview.slice(0, 800),
    codeCells,
    textCells: cells.length - codeCells,
    layers: layers.slice(0, 120),
    pythonVersion: typeof version === 'string' ? version : null,
    unreadable: false
  }
}

const UNREADABLE: Summary = {
  title: '',
  preview: '',
  codeCells: 0,
  textCells: 0,
  layers: [],
  pythonVersion: null,
  unreadable: true
}

/** A folder of notebooks the user owns, plus the ones they opened elsewhere. */
export class VaultService {
  private cache = new Map<string, { stamp: string; summary: Summary }>()

  constructor(private readonly o: VaultServiceOptions) {}

  root(): string {
    const saved = this.o.persistence.getPreference<unknown>('vaultPath', null)
    // Compared as text everywhere, so one form only: "/a/b/" is "/a/b"
    return resolve(typeof saved === 'string' && isAbsolute(saved) ? saved : this.o.defaultRoot)
  }

  setRoot(path: string): void {
    this.o.persistence.setPreference('vaultPath', resolve(path))
  }

  async list(): Promise<VaultListing> {
    const root = this.root()
    const rootExists = existsSync(root)
    const { paths, truncated } = rootExists ? await this.scan(root) : { paths: [], truncated: false }
    const recents = this.o.persistence.listRecentNotebooks(200)
    const openedAt = new Map(recents.map((r) => [r.filePath, r.lastOpenedAt]))
    const pins = new Set(this.pins())
    const open = this.openSessions()

    const all = new Set([...paths, ...recents.map((r) => r.filePath)])
    const queue = [...all]
    const notebooks: VaultNotebook[] = []
    const worker = async (): Promise<void> => {
      for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
        const inVault = this.isInside(path)
        const stat = await fs.stat(path).catch(() => null)
        // A vault file that vanished is simply gone; only outside ones are remembered
        if (!stat && inVault) continue
        notebooks.push({
          path,
          name: basename(path, extOf(path)),
          pythonOnly: isCopy(path),
          folder: inVault ? relative(root, dirname(path)) : dirname(path),
          inVault,
          missing: !stat,
          pinned: pins.has(path),
          open: open.has(path),
          modifiedAt: stat?.mtimeMs ?? 0,
          lastOpenedAt: openedAt.get(path) ?? null,
          ...(stat ? await this.summary(path, `${stat.mtimeMs}:${stat.size}`, stat.size) : { ...UNREADABLE, unreadable: false })
        })
      }
    }
    await Promise.all(Array.from({ length: READ_AT_ONCE }, worker))
    for (const path of this.cache.keys()) if (!all.has(path)) this.cache.delete(path)
    notebooks.sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path))
    return { root, rootExists, notebooks, drafts: this.drafts(), truncated }
  }

  async create(name: string, folder = ''): Promise<NotebookSession> {
    const dir = resolve(this.root(), folder)
    if (dir !== this.root() && !(this.isInside(dir) && (await this.reallyInside(dir)))) {
      throw new Error('That folder is outside the vault.')
    }
    const path = join(dir, this.fileName(name))
    await fs.mkdir(dir, { recursive: true })
    // Claim the name first, so two requests can never share or replace a file
    try {
      await fs.writeFile(path, '', { flag: 'wx' })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      throw new Error(`A notebook named "${name.trim()}" already exists here.`)
    }
    const session = this.o.sessions.placeholderOrNew()
    session.store.startNew(name.trim())
    try {
      await session.store.saveFile(path)
    } catch (err) {
      await fs.unlink(path).catch(() => {})
      throw err
    }
    this.o.sessions.setActiveSession(session.sessionId)
    return session
  }

  async rename(path: string, name: string): Promise<string> {
    await this.assertKnown(path)
    const lone = isCopy(path)
    const target = join(dirname(path), lone ? copyPath(this.fileName(name)) : this.fileName(name))
    if (target === path) return path
    // On case-insensitive disks, changing only the case finds the file itself
    const [from, to] = await Promise.all([fs.stat(path), fs.lstat(target).catch(() => null)])
    if (to && !(to.dev === from.dev && to.ino === from.ino)) {
      throw new Error(`A notebook named "${name.trim()}" already exists here.`)
    }
    // A lone one would become the copy of whatever notebook has that name
    if (lone && (await fs.lstat(join(dirname(path), this.fileName(name))).catch(() => null))) throw new Error(`A notebook named "${name.trim()}" already exists here.`)
    // Its Python copy goes along, and must not replace another
    const [copy, other] = lone ? [] : await Promise.all([fs.lstat(copyPath(path)).catch(() => null), fs.lstat(copyPath(target)).catch(() => null)])
    if (other && !(copy && other.dev === copy.dev && other.ino === copy.ino)) {
      throw new Error(`A file named "${basename(copyPath(target))}" already exists here.`)
    }
    const session = this.openSessions().get(path)
    if (session?.store.getDocument().dirty) await session.store.saveFile()
    await fs.rename(path, target)
    this.o.persistence.moveNotebook(path, target, basename(target))
    this.o.persistence.setPreference('pins', this.pins().map((p) => (p === path ? target : p)))
    session?.store.relocate(target)
    if (copy && (await this.o.copy?.move(path, target).catch(() => false))) await this.o.renamed?.(target).catch(() => {})
    return target
  }

  async duplicate(path: string): Promise<string> {
    await this.assertKnown(path)
    if (isCopy(path)) throw new Error('Open it first. That makes the notebook, which can be duplicated.')
    const stem = join(dirname(path), basename(path, EXT))
    for (let n = 1; n < 1000; n++) {
      const target = `${stem} copy${n === 1 ? '' : ` ${n}`}${EXT}`
      try {
        await fs.copyFile(path, target, constants.COPYFILE_EXCL)
        return target
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
    }
    throw new Error('Too many copies already exist.')
  }

  async trash(path: string): Promise<void> {
    await this.assertKnown(path)
    if (this.openSessions().has(path)) throw new Error('Close this notebook before moving it to the trash.')
    await this.o.trash(path)
    const copy = copyPath(path)
    if (!isCopy(path) && (await fs.lstat(copy).catch(() => null))?.isFile()) await this.o.trash(copy)
    await this.forget(path)
  }

  async assertKnown(path: string): Promise<void> {
    const known =
      (path.endsWith(EXT) || (isCopy(path) && this.isInside(path))) &&
      resolve(path) === path &&
      ((this.isInside(path) && (await this.reallyInside(dirname(path)))) ||
        this.o.persistence.listRecentNotebooks(200).some((r) => r.filePath === path))
    const stat = await (this.isInside(path) ? fs.lstat(path) : fs.stat(path)).catch(() => null)
    if (!known || !stat?.isFile()) {
      throw new Error('That notebook is not in the vault.')
    }
  }

  async pin(path: string, on: boolean): Promise<void> {
    const rest = this.pins().filter((p) => p !== path)
    this.o.persistence.setPreference('pins', on ? [...rest, path] : rest)
  }

  async forget(path: string): Promise<void> {
    this.o.persistence.removeRecentNotebook(path)
    await this.pin(path, false)
  }

  recover(notebookId: string): NotebookSession {
    const draft = this.o.persistence.listRecoverySnapshots().find((d) => d.notebookId === notebookId)
    if (!draft) throw new Error('That draft is no longer available.')
    const session = this.o.sessions.placeholderOrNew()
    session.store.loadDraft(draft.payloadJson, notebookId, draft.name)
    this.o.sessions.setActiveSession(session.sessionId)
    return session
  }

  discardDraft(notebookId: string): void {
    this.o.persistence.clearRecoverySnapshot(notebookId)
  }

  private drafts(): VaultDraft[] {
    const open = new Set(
      this.o.sessions.listSessionIds().map((id) => this.o.sessions.getSession(id)!.store.getDocument().id)
    )
    return this.o.persistence
      .listRecoverySnapshots()
      .filter((d) => d.filePath === null && !open.has(d.notebookId))
      .map((d) => {
        let preview = ''
        try {
          preview = summarize(d.payloadJson).preview
        } catch {
          // still listed, so it can be discarded
        }
        return { notebookId: d.notebookId, name: d.name.replace(/\.ipynb$/, ''), updatedAt: d.updatedAt, preview }
      })
  }

  private pins(): string[] {
    const saved = this.o.persistence.getPreference<unknown>('pins', [])
    return Array.isArray(saved) ? saved.filter((p): p is string => typeof p === 'string') : []
  }

  private openSessions(): Map<string, NotebookSession> {
    const map = new Map<string, NotebookSession>()
    for (const id of this.o.sessions.listSessionIds()) {
      const session = this.o.sessions.getSession(id)!
      const path = session.store.getDocument().filePath
      if (path) map.set(path, session)
    }
    return map
  }

  private isInside(path: string): boolean {
    const rel = relative(this.root(), path)
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  }

  /** Follows links: the folder, or its nearest existing parent, must still be in the vault. */
  private async reallyInside(dir: string): Promise<boolean> {
    const root = await fs.realpath(this.root()).catch(() => null)
    if (root === null) return true
    for (let d = dir; ; d = dirname(d)) {
      const real = await fs.realpath(d).catch(() => null)
      if (real === null) {
        if (dirname(d) === d) return false
        continue
      }
      const rel = relative(root, real)
      return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
    }
  }

  private fileName(name: string): string {
    const clean = name.trim().replace(/\.ipynb$/i, '').trim()
    // eslint-disable-next-line no-control-regex
    if (!clean || clean.length > 120 || clean.startsWith('.') || /[\\/:*?"<>|\u0000-\u001f]/.test(clean)) {
      throw new Error('That name cannot be used. Avoid slashes, leading dots and special characters.')
    }
    return clean + EXT
  }

  /** Symbolic links are not followed, so a vault cannot reach outside itself. */
  private async scan(root: string): Promise<{ paths: string[]; truncated: boolean }> {
    const paths: string[] = []
    let level = [root]
    for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
      const next: string[] = []
      for (const dir of level) {
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
        const here = new Set(entries.map((e) => e.name))
        for (const e of entries) {
          if (e.name.startsWith('.')) continue
          if (e.isDirectory() && !SKIP.has(e.name)) next.push(join(dir, e.name))
          else if (e.isFile() && (e.name.endsWith(EXT) || (this.o.copy && isCopy(e.name) && !here.has(e.name.slice(0, -COPY.length) + EXT)))) {
            if (paths.length >= MAX_NOTEBOOKS) return { paths, truncated: true }
            paths.push(join(dir, e.name))
          }
        }
      }
      level = next
    }
    return { paths, truncated: false }
  }

  private async content(path: string): Promise<string> {
    const raw = await fs.readFile(path, 'utf8')
    if (!isCopy(path) || !this.o.copy) return raw
    if (hasConflictMarks(raw)) throw new Error('It holds merge conflict marks.')
    return this.o.copy.read(raw)
  }

  private async summary(path: string, stamp: string, size: number): Promise<Summary> {
    const hit = this.cache.get(path)
    if (hit?.stamp === stamp) return hit.summary
    let summary = UNREADABLE
    try {
      if (size <= MAX_READ) summary = summarize(await this.content(path))
    } catch {
      // damaged or unreadable: listed, but marked
    }
    this.cache.set(path, { stamp, summary })
    return summary
  }
}
