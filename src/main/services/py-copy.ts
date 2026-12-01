import { createHash, randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { basename, dirname, join } from 'path'
import { isDeepStrictEqual } from 'util'
import type { Arctic } from './arctic'
import { cleanNotebook, text } from './notebook-clean'

/** Beside the notebook, under a name no import can find: `torch.ipynb` must not make a `torch.py`. */
export const copyPath = (notebook: string): string => `${notebook.replace(/\.ipynb$/i, '')}.nb.py`

export const isCopy = (path: string): boolean => /\.nb\.py$/i.test(path)

interface Memory {
  getPreference<T>(key: string, fallback: T): T
  setPreference<T>(key: string, value: T): void
}

/**
 * The file beside the notebook, compared with it:
 * absent; same; mine (only the notebook changed); theirs (only the file changed);
 * both; conflict (merge marks in it); foreign (no plain file, or not readable).
 */
export interface CopyState {
  kind: 'absent' | 'same' | 'mine' | 'theirs' | 'both' | 'conflict' | 'foreign'
  text: string
}

const MAX_BYTES = 64 * 1024 * 1024
const unix = (s: string): string => s.replace(/\r\n?/g, '\n')
const digest = (s: string): string => createHash('sha256').update(unix(s)).digest('hex')

/** All three marks, in order, at the start of lines. In text cells they would be behind a `#`. */
export function hasConflictMarks(py: string): boolean {
  // One pass: a hostile file must not make a pattern go back and forth
  const wanted = [/^<{7}(?: |$)/, /^={7}$/, /^>{7}(?: |$)/]
  let step = 0
  for (let at = 0; at <= py.length; ) {
    let end = py.indexOf('\n', at)
    if (end < 0) end = py.length
    const c = py.charCodeAt(at)
    if (c === 60 || c === 61 || c === 62) {
      const line = py.slice(at, Math.min(end, at + 200)).replace(/\r$/, '')
      if (wanted[step].test(line) && ++step === 3) return true
    }
    at = end + 1
  }
  return false
}

export class OtherLanguage extends Error {
  readonly otherLanguage = true
}

/** The notebook as Python text that git and other programs understand. Output never leaves the .ipynb. */
export class PyCopy {
  private line: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly engine: Pick<Arctic, 'toPy' | 'fromPy'>,
    private readonly memory: Memory | null
  ) {}

  /** Only text that gives back exactly this notebook, or an error naming the cell. */
  async render(raw: string): Promise<string> {
    const clean = cleanNotebook(raw)
    const nb = JSON.parse(clean) as Notebook
    const spec = nb.metadata?.kernelspec?.language ?? nb.metadata?.language_info?.name
    if (typeof spec === 'string' && !/^(i?python\d?)$/i.test(spec)) throw new OtherLanguage(`This notebook is in ${spec}.`)
    const py = await this.engine.toPy(clean)
    const back = JSON.parse(await this.engine.fromPy(py)) as Notebook
    const cells = nb.cells ?? []
    const wrong = Array.from({ length: Math.max(cells.length, back.cells?.length ?? 0) }, (_, i) => i).find((i) => !sameCell(cells[i], back.cells?.[i]))
    if (wrong !== undefined) throw new Error(`Cell ${wrong + 1} would not come back the same from the .nb.py, so nothing was written.`)
    if (!isDeepStrictEqual(back.metadata ?? {}, nb.metadata ?? {})) throw new Error("The notebook's settings would not come back the same from the .nb.py, so nothing was written.")
    return py
  }

  read(py: string): Promise<string> {
    return this.engine.fromPy(py)
  }

  async state(notebook: string, rendered: string): Promise<CopyState> {
    const path = await this.path(notebook)
    const stat = await fs.lstat(path).catch(() => null)
    if (!stat) return { kind: 'absent', text: '' }
    if (!stat.isFile() || stat.size > MAX_BYTES) return { kind: 'foreign', text: '' }
    const disk = await fs.readFile(path, 'utf8')
    if (unix(disk) === rendered) {
      this.remember(path, rendered)
      return { kind: 'same', text: disk }
    }
    if (hasConflictMarks(disk)) return { kind: 'conflict', text: disk }
    const agreed = this.memory?.getPreference<string | null>(key(path), null)
    if (agreed === digest(disk)) return { kind: 'mine', text: disk }
    return { kind: agreed === digest(rendered) ? 'theirs' : 'both', text: disk }
  }

  /** After a save: follow the notebook, unless someone else wrote to the file or took it away. */
  sync(notebook: string, raw: string): Promise<void> {
    return this.next(async () => {
      const path = await this.path(notebook)
      // Most notebooks have no copy, and cost nothing here
      if (!(await fs.lstat(path).catch(() => null))) return
      const rendered = await this.render(raw)
      if ((await this.state(notebook, rendered)).kind === 'mine') await this.put(path, rendered)
    })
  }

  /** For a commit, which has checked the state. */
  write(notebook: string, rendered: string): Promise<void> {
    return this.next(async () => {
      const { kind } = await this.state(notebook, rendered)
      if (kind === 'absent' || kind === 'mine') return this.put(await this.path(notebook), rendered)
      if (kind !== 'same') throw new Error(`${basename(copyPath(notebook))} was changed outside Tundra meanwhile.`)
    })
  }

  /** The file's version, as a notebook. `agree` once the notebook holds it, and not before. */
  async take(notebook: string): Promise<{ raw: string; agree: () => void }> {
    const path = await this.path(notebook)
    const py = await this.plain(path)
    return { raw: await this.read(py), agree: () => this.remember(path, py) }
  }

  /** The notebook's version replaces the file's. */
  keepMine(notebook: string, raw: string): Promise<void> {
    return this.next(async () => {
      const path = await this.path(notebook)
      const rendered = await this.render(raw)
      await this.plain(path)
      await this.put(path, rendered)
    })
  }

  /** The notebook to open for a .nb.py, made from it in a fresh clone. */
  async openable(py: string): Promise<string> {
    if (!isCopy(py)) throw new Error('Only .nb.py files are notebooks. Export makes other Python files.')
    const real = await fs.realpath(py)
    const notebook = join(dirname(real), `${basename(real).replace(/\.nb\.py$/i, '')}.ipynb`)
    if (await fs.lstat(notebook).catch(() => null)) return notebook
    const theirs = await this.take(notebook)
    // Never over a notebook that appeared meanwhile
    await fs.writeFile(notebook, theirs.raw, { flag: 'wx' })
    theirs.agree()
    return notebook
  }

  /** The notebook was renamed; its copy goes along, and is known by its earlier names. */
  async move(from: string, to: string): Promise<boolean> {
    return this.next(() => this.moveNow(from, to))
  }

  private async moveNow(from: string, to: string): Promise<boolean> {
    // Names, not what a link leads to: that belongs to another notebook
    const named = async (p: string): Promise<string> => copyPath(join(await fs.realpath(dirname(p)), basename(p)))
    const [a, b] = [await named(from), await named(to)]
    const [stat, there] = [await fs.lstat(a).catch(() => null), await fs.lstat(b).catch(() => null)]
    if (!stat?.isFile()) return false
    if (there && !(there.dev === stat.dev && there.ino === stat.ino)) throw new Error(`A file named "${basename(b)}" already exists here.`)
    await fs.rename(a, b)
    const agreed = this.memory?.getPreference<string | null>(key(a), null)
    if (agreed) this.memory?.setPreference(key(b), agreed)
    this.memory?.setPreference(was(b), [a, ...this.earlier(a)].filter((p) => p !== b).slice(0, 20))
    return true
  }

  /** Where the copy was before its notebook was renamed, newest first. */
  earlier(path: string): string[] {
    const saved = this.memory?.getPreference<unknown>(was(path), [])
    return Array.isArray(saved) ? saved.filter((p): p is string => typeof p === 'string') : []
  }

  private async plain(path: string): Promise<string> {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error(`${basename(path)} is not a file Tundra can read.`)
    const py = await fs.readFile(path, 'utf8')
    if (hasConflictMarks(py)) throw new Error(`${basename(path)} holds merge conflict marks. Resolve them first.`)
    return py
  }

  private async put(path: string, rendered: string): Promise<void> {
    const mode = (await fs.stat(path).catch(() => null))?.mode
    const tmp = join(dirname(path), `.${basename(path)}.tundra-tmp-${randomUUID()}`)
    try {
      await fs.writeFile(tmp, rendered, 'utf8')
      if (mode !== undefined) await fs.chmod(tmp, mode & 0o777)
      await fs.rename(tmp, path)
    } catch (err) {
      await fs.rm(tmp, { force: true })
      throw err
    }
    this.remember(path, rendered)
  }

  private async path(notebook: string): Promise<string> {
    return copyPath(await fs.realpath(notebook).catch(async () => join(await fs.realpath(dirname(notebook)), basename(notebook))))
  }

  private remember(path: string, content: string): void {
    const hash = digest(content)
    if (this.memory && this.memory.getPreference<string | null>(key(path), null) !== hash) this.memory.setPreference(key(path), hash)
  }

  /** One at a time, so two writers never both find the file unchanged. */
  private next<T>(task: () => Promise<T>): Promise<T> {
    const mine = this.line.then(task)
    this.line = mine.catch(() => {})
    return mine
  }
}

const was = (path: string): string => `py-copy-was:${path}`
const key = (path: string): string => `py-copy:${path}`

interface Cell {
  id?: string
  cell_type?: string
  source?: unknown
  metadata?: unknown
  attachments?: unknown
}
interface Notebook {
  cells?: Cell[]
  metadata?: { kernelspec?: { language?: unknown }; language_info?: { name?: unknown } }
}

function sameCell(a: Cell | undefined, b: Cell | undefined): boolean {
  return (
    !!a && !!b && a.id === b.id && a.cell_type === b.cell_type &&
    unix(text(a.source)) === unix(text(b.source)) &&
    isDeepStrictEqual(a.metadata ?? {}, b.metadata ?? {}) &&
    isDeepStrictEqual(a.attachments ?? {}, b.attachments ?? {})
  )
}
