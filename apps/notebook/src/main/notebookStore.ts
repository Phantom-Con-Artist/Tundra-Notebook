import { EventEmitter } from 'events'
import { existsSync, promises as fs } from 'fs'
import { basename, dirname, join } from 'path'
import { isDeepStrictEqual } from 'util'
import { randomUUID } from 'crypto'
import type {
  CellOutput,
  CellType,
  NotebookCell,
  NotebookCellMetadata,
  NotebookDocument,
  NotebookMetadata,
  TundraCellMetadata,
  TundraNotebookMetadata
} from '@shared/types'
import { NbformatV4Schema } from '@shared/schemas/nbformat'
import { sameFile, type PersistenceService } from './services/persistence-service'

function normalizeSource(src: string | string[] | undefined): string {
  if (Array.isArray(src)) return src.join('')
  return typeof src === 'string' ? src : ''
}

function toNbformatSource(src: string): string[] {
  if (!src) return []
  const lines = src.split('\n')
  return lines.map((line, idx) => (idx < lines.length - 1 ? `${line}\n` : line))
}

function createDefaultTundraMetadata(): TundraNotebookMetadata {
  const now = new Date().toISOString()
  return {
    schemaVersion: '1.0',
    app: 'tundra-notebook',
    createdAt: now,
    updatedAt: now,
    environment: {
      gpuMode: 'auto',
      packages: []
    },
    kernel: {},
    ai: {
      autoSaveOnMcpEdit: false
    }
  }
}

function normalizeTundraMetadata(raw: unknown): TundraNotebookMetadata {
  const base = createDefaultTundraMetadata()
  if (!raw || typeof raw !== 'object') return base
  const obj = raw as Partial<TundraNotebookMetadata>
  return {
    ...base,
    ...obj,
    schemaVersion: '1.0',
    app: 'tundra-notebook',
    environment: {
      ...base.environment,
      ...(obj.environment || {}),
      packages: Array.isArray(obj.environment?.packages) ? obj.environment.packages : []
    },
    kernel: {
      ...base.kernel,
      ...(obj.kernel || {})
    },
    ai: {
      ...base.ai,
      ...(obj.ai || {})
    }
  }
}

const NOTEBOOK_ID = /^[A-Za-z0-9_-]{1,64}$/

/** IDs come from files and reach paths and the database, so never trust them. */
function readNotebookId(tundra: unknown): string | null {
  const id = (tundra as TundraNotebookMetadata | undefined)?.notebookId
  return typeof id === 'string' && NOTEBOOK_ID.test(id) ? id : null
}

const CELL_FIELDS = new Set(['id', 'cell_type', 'source', 'metadata', 'execution_count', 'outputs'])
const NOTEBOOK_FIELDS = new Set(['nbformat', 'nbformat_minor', 'metadata', 'cells'])

function unknownFields(obj: object, known: Set<string>): Record<string, unknown> | undefined {
  const rest = Object.entries(obj).filter(([key]) => !known.has(key))
  return rest.length ? Object.fromEntries(rest) : undefined
}

export interface NotebookStoreOptions {
  persistence?: PersistenceService
  autosaveDelayMs?: number
}

export class NotebookStore extends EventEmitter {
  private doc: NotebookDocument
  private persistence?: PersistenceService
  private autosaveDelayMs: number
  private autosaveTimer: NodeJS.Timeout | null = null
  private saveInFlight: Promise<NotebookDocument> | null = null
  // display_id is transient in nbformat, so it lives beside the outputs and is never saved
  private displayIds = new WeakMap<CellOutput, string>()
  private pendingClears = new Set<string>()
  private revision = 0
  /** Counts changes that belong in the file. */
  private edits = 0
  /** Counts documents loaded into this store. */
  private loads = 0

  constructor(options: NotebookStoreOptions = {}) {
    super()
    this.persistence = options.persistence
    this.autosaveDelayMs = options.autosaveDelayMs ?? 2500
    this.doc = this.createEmptyDocument()
  }

  private createEmptyDocument(): NotebookDocument {
    return {
      id: randomUUID(),
      filePath: null,
      name: 'Untitled.ipynb',
      dirty: false,
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: {
          display_name: 'Python 3 (Tundra uv)',
          language: 'python',
          name: 'python3'
        },
        language_info: {
          name: 'python',
          version: '3.12'
        },
        tundra: createDefaultTundraMetadata()
      },
      cells: [
        {
          id: randomUUID(),
          cell_type: 'markdown',
          source: '# Tundra Notebook\nStandalone `.ipynb` workspace with inbuilt **uv** runtime & zero-config **MCP** for your local AI CLIs.',
          metadata: {},
          execution_count: null,
          outputs: []
        },
        {
          id: randomUUID(),
          cell_type: 'code',
          source: 'import sys, platform\nprint(f"Python {sys.version.split()[0]} on {platform.system()} ({platform.machine()})")',
          metadata: {},
          execution_count: null,
          outputs: []
        }
      ]
    }
  }

  getDocument(): NotebookDocument {
    return this.doc
  }

  getCell(cellId: string): NotebookCell | undefined {
    return this.doc.cells.find((c) => c.id === cellId)
  }

  getCellByIndex(index: number): NotebookCell | undefined {
    return this.doc.cells[index]
  }

  serializeDocument(doc: NotebookDocument = this.doc): string {
    const updatedTundra: TundraNotebookMetadata = {
      ...normalizeTundraMetadata(doc.metadata.tundra),
      notebookId: doc.id,
      updatedAt: new Date().toISOString()
    }
    const nextMetadata: NotebookMetadata = {
      ...doc.metadata,
      tundra: updatedTundra
    }

    const payload = {
      ...doc.extra,
      cells: doc.cells.map((cell) => {
        const base: Record<string, unknown> = {
          ...cell.extra,
          id: cell.id,
          cell_type: cell.cell_type,
          metadata: cell.metadata,
          source: toNbformatSource(cell.source)
        }
        if (cell.cell_type === 'code') {
          base.execution_count = cell.execution_count
          base.outputs = cell.outputs
        }
        return base
      }),
      metadata: nextMetadata,
      nbformat: doc.nbformat,
      // Cell IDs, which Tundra always writes, need at least 4.5
      nbformat_minor: Math.max(5, doc.nbformat_minor)
    }
    return JSON.stringify(payload, null, 2) + '\n'
  }

  newNotebook(): NotebookDocument {
    this.cancelAutosave()
    this.loads++
    this.doc = this.createEmptyDocument()
    this.emitChange()
    return this.doc
  }

  /** A titled notebook, ready to be saved under its own name. */
  startNew(title: string): NotebookDocument {
    this.cancelAutosave()
    const empty = this.createEmptyDocument()
    const [heading, code] = empty.cells
    this.loads++
    this.doc = {
      ...empty,
      cells: [
        { ...heading, source: `# ${title}` },
        { ...code, source: '' }
      ]
    }
    this.emitChange()
    return this.doc
  }

  /** Reopen unsaved work under its original identity. */
  loadDraft(payload: string, notebookId: string, name: string): NotebookDocument {
    const parsed = this.parse(payload)
    this.cancelAutosave()
    this.loads++
    this.doc = { ...parsed, id: notebookId, filePath: null, name, dirty: true }
    this.emitChange()
    return this.doc
  }

  /** The file was renamed on disk by the app. */
  relocate(filePath: string): void {
    this.doc = { ...this.doc, filePath, name: basename(filePath) }
    this.emitChange()
  }

  /** Put pending edits somewhere safe: the file, or a recovery draft. */
  async flush(): Promise<void> {
    if (!this.doc.dirty) return
    if (this.doc.filePath) {
      await this.saveFile()
    } else {
      this.cancelAutosave()
      this.persistence?.saveRecoverySnapshot(this.doc.id, null, this.doc.name, this.serializeDocument())
    }
  }

  async openFile(filePath: string): Promise<NotebookDocument> {
    const parsed = this.parse(await fs.readFile(filePath, 'utf-8'))
    this.cancelAutosave()
    const fileId = readNotebookId(parsed.metadata.tundra)
    const notebookId =
      this.persistence?.resolveNotebookId(filePath, fileId) ?? fileId ?? randomUUID()
    this.loads++
    this.doc = {
      ...parsed,
      id: notebookId,
      filePath,
      name: basename(filePath),
      metadata: {
        ...parsed.metadata,
        tundra: { ...normalizeTundraMetadata(parsed.metadata.tundra), notebookId }
      }
    }

    this.persistence?.upsertRecentNotebook(
      filePath,
      this.doc.name,
      this.doc.metadata.tundra?.environment.pythonPath ?? null
    )
    this.emitChange()
    return this.doc
  }

  private parse(raw: string): NotebookDocument {
    const validated = NbformatV4Schema.parse(JSON.parse(raw))
    const rawMeta = (validated.metadata as NotebookMetadata) || {}
    const seenIds = new Set<string>()
    const uniqueId = (id: string | undefined): string => {
      // nbformat's own rule; a name every object has would confuse any lookup
      const usable = id !== undefined && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !(id in {})
      const next = usable && !seenIds.has(id) ? id : randomUUID()
      seenIds.add(next)
      return next
    }
    const cells: NotebookCell[] = validated.cells.map((cell) => ({
      id: uniqueId(cell.id),
      cell_type: cell.cell_type,
      source: normalizeSource(cell.source),
      metadata: (cell.metadata as NotebookCellMetadata) || {},
      execution_count: typeof cell.execution_count === 'number' ? cell.execution_count : null,
      outputs: Array.isArray(cell.outputs) ? (cell.outputs as CellOutput[]) : [],
      extra: unknownFields(cell, CELL_FIELDS)
    }))

    return {
      id: randomUUID(),
      filePath: null,
      name: 'Untitled.ipynb',
      dirty: false,
      nbformat: validated.nbformat,
      nbformat_minor: validated.nbformat_minor,
      metadata: rawMeta,
      cells,
      extra: unknownFields(validated, NOTEBOOK_FIELDS)
    }
  }

  async saveFile(targetPath?: string): Promise<NotebookDocument> {
    // One write at a time; an earlier failure is that caller's to report
    while (this.saveInFlight) await this.saveInFlight.catch(() => {})
    if (this.disposed) throw new Error('This notebook was closed, so nothing was written.')
    const task = this.performAtomicSave(targetPath)
    this.saveInFlight = task
    try {
      return await task
    } finally {
      if (this.saveInFlight === task) {
        this.saveInFlight = null
      }
    }
  }

  private async performAtomicSave(targetPath?: string): Promise<NotebookDocument> {
    const filePath = targetPath || this.doc.filePath
    if (!filePath) {
      throw new Error('No file path specified for saving.')
    }

    this.cancelAutosave()

    // Save As leaves the original file behind with its own ID and history
    const savedEdits = this.edits
    const loaded = this.loads
    const previousId = this.doc.id
    const previousPath = this.doc.filePath
    const isCopy = previousPath !== null && !sameFile(previousPath, filePath) && existsSync(previousPath)
    const notebookId = isCopy ? randomUUID() : previousId

    const updatedTundra: TundraNotebookMetadata = {
      ...normalizeTundraMetadata(this.doc.metadata.tundra),
      notebookId,
      updatedAt: new Date().toISOString()
    }
    const nextMetadata: NotebookMetadata = {
      ...this.doc.metadata,
      tundra: updatedTundra
    }
    const serialized = this.serializeDocument({
      ...this.doc,
      id: notebookId,
      metadata: nextMetadata
    })

    // Atomic replacement: write temp file in target directory, then rename
    await fs.mkdir(dirname(filePath), { recursive: true })
    // Through a link, replace what it points to; and keep the file's own permissions
    const realPath = await fs.realpath(filePath).catch(() => filePath)
    const mode = (await fs.stat(realPath).catch(() => null))?.mode
    const dir = dirname(realPath)
    const tmpPath = join(dir, `.${basename(realPath)}.tundra-tmp-${randomUUID()}`)
    try {
      await fs.writeFile(tmpPath, serialized, 'utf-8')
      if (mode !== undefined) await fs.chmod(tmpPath, mode & 0o777)
      await fs.rename(tmpPath, realPath)
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {})
      throw err
    }

    this.persistence?.recordNotebookId(filePath, notebookId, notebookId)
    this.persistence?.clearRecoverySnapshot(previousId)
    // Another notebook was loaded here meanwhile: the file is written, but this is not its document
    if (this.loads !== loaded) return this.doc

    this.doc = {
      ...this.doc,
      id: notebookId,
      filePath,
      name: basename(filePath),
      metadata: {
        ...this.doc.metadata,
        tundra: {
          ...normalizeTundraMetadata(this.doc.metadata.tundra),
          notebookId,
          updatedAt: updatedTundra.updatedAt
        }
      },
      // Anything changed while the file was being written is not on disk yet
      dirty: this.edits !== savedEdits
    }
    if (this.doc.dirty) this.scheduleAutosave()

    this.persistence?.upsertRecentNotebook(
      filePath,
      this.doc.name,
      this.doc.metadata.tundra?.environment.pythonPath ?? null
    )
    this.emitChange()
    return this.doc
  }

  private scheduleAutosave(): void {
    if (this.disposed || this.autosaveDelayMs <= 0) return
    this.cancelAutosave()
    this.autosaveTimer = setTimeout(async () => {
      this.autosaveTimer = null
      if (!this.doc.dirty) return
      try {
        if (this.doc.filePath) {
          await this.saveFile(this.doc.filePath)
        } else if (this.persistence) {
          this.persistence.saveRecoverySnapshot(
            this.doc.id,
            null,
            this.doc.name,
            this.serializeDocument(this.doc)
          )
        }
      } catch (err) {
        this.emit('autosave_error', err)
      }
    }, this.autosaveDelayMs)
  }

  private cancelAutosave(): void {
    if (this.autosaveTimer) {
      clearTimeout(this.autosaveTimer)
      this.autosaveTimer = null
    }
  }

  /** Closed. What still holds it must not write to its file. */
  disposed = false

  dispose(): void {
    this.disposed = true
    this.cancelAutosave()
  }

  updateTundraMetadata(patch: Partial<TundraNotebookMetadata>, markDirty = false): TundraNotebookMetadata {
    const current = normalizeTundraMetadata(this.doc.metadata.tundra)
    const next: TundraNotebookMetadata = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
      environment: {
        ...current.environment,
        ...(patch.environment || {})
      },
      kernel: {
        ...current.kernel,
        ...(patch.kernel || {})
      },
      ai: {
        ...current.ai,
        ...(patch.ai || {})
      }
    }
    this.doc = {
      ...this.doc,
      metadata: {
        ...this.doc.metadata,
        tundra: next
      }
    }
    if (markDirty) this.touch()
    else this.emitChange()
    return next
  }

  updateCellTundraMetadata(cellId: string, patch: Partial<TundraCellMetadata>): void {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return
    const cell = this.doc.cells[idx]
    const nextTundra: TundraCellMetadata = {
      ...(cell.metadata.tundra || {}),
      ...patch
    }
    const cells = [...this.doc.cells]
    cells[idx] = {
      ...cell,
      metadata: {
        ...cell.metadata,
        tundra: nextTundra
      }
    }
    this.doc = { ...this.doc, cells }
    this.touch()
  }

  recordInstalledPackages(packageNames: string[]): void {
    const current = normalizeTundraMetadata(this.doc.metadata.tundra)
    const now = new Date().toISOString()
    const existing = new Map(current.environment.packages.map((p) => [p.name, p]))
    for (const rawName of packageNames) {
      const cleanName = rawName.split(/[=<>!~]/)[0].trim()
      if (cleanName) {
        existing.set(cleanName, { name: cleanName, installedAt: now })
      }
    }
    this.updateTundraMetadata(
      {
        environment: {
          ...current.environment,
          packages: Array.from(existing.values())
        }
      },
      true
    )
  }

  insertCell(
    index: number,
    cellType: CellType = 'code',
    source = '',
    editedBy = 'user'
  ): NotebookCell {
    const clampedIndex = Math.max(0, Math.min(index, this.doc.cells.length))
    const newCell: NotebookCell = {
      id: randomUUID(),
      cell_type: cellType,
      source,
      metadata: {
        tundra: {
          lastEditedBy: editedBy
        }
      },
      execution_count: null,
      outputs: []
    }
    const cells = [...this.doc.cells]
    cells.splice(clampedIndex, 0, newCell)
    this.doc = { ...this.doc, cells }
    this.touch()
    return newCell
  }

  updateCellSource(cellId: string, source: string, editedBy = 'user'): NotebookCell | null {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return null
    const prev = this.doc.cells[idx]
    const updated: NotebookCell = {
      ...prev,
      source,
      metadata: {
        ...prev.metadata,
        tundra: {
          ...(prev.metadata.tundra || {}),
          lastEditedBy: editedBy
        }
      }
    }
    const cells = [...this.doc.cells]
    cells[idx] = updated
    this.doc = { ...this.doc, cells }
    this.touch()
    return updated
  }

  updateCellType(cellId: string, cellType: CellType): NotebookCell | null {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return null
    const current = this.doc.cells[idx]
    const updated: NotebookCell = {
      ...current,
      cell_type: cellType,
      outputs: cellType === 'code' ? current.outputs : [],
      execution_count: cellType === 'code' ? current.execution_count : null
    }
    const cells = [...this.doc.cells]
    cells[idx] = updated
    this.doc = { ...this.doc, cells }
    this.touch()
    return updated
  }

  deleteCell(cellId: string): boolean {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return false
    const cells = this.doc.cells.filter((c) => c.id !== cellId)
    this.doc = { ...this.doc, cells }
    this.touch()
    return true
  }

  /** Many cells at once, as one change. */
  replaceCells(cells: NotebookCell[]): void {
    this.doc = { ...this.doc, cells }
    this.touch()
  }

  /** The cells a notebook file would give, without touching this one. */
  readCells(raw: string): NotebookCell[] {
    return this.parse(raw).cells
  }

  /** The cells of another copy of this notebook. Output stays, as it would if the code were typed. */
  cellsFrom(raw: string): NotebookCell[] {
    const now = new Map(this.doc.cells.map((c) => [c.id, c]))
    return this.parse(raw).cells.map((c) => {
      const same = now.get(c.id)
      // What Tundra notes about runs is not part of any copy
      const { run: _r, lastRunAt: _l, durationMs: _d, memory: _m, lastEditedBy: _e, ...theirs } = c.metadata.tundra ?? {}
      const tundra = { ...theirs, ...same?.metadata.tundra }
      const { tundra: _t, ...rest } = c.metadata
      const metadata = Object.keys(tundra).length ? { ...rest, tundra } : rest
      if (!same || same.cell_type !== c.cell_type) return { ...c, metadata, outputs: [], execution_count: null }
      // As if it had been typed: the output is old until it is run, or the code returns
      if (same.source !== c.source) return { ...c, metadata, outputs: same.outputs, execution_count: same.execution_count }
      return isDeepStrictEqual([metadata, c.extra ?? {}], [same.metadata, same.extra ?? {}]) ? same : { ...same, metadata, extra: c.extra }
    })
  }

  /** The notebook's own settings from another copy of it. Tundra's stay. */
  adoptMetadata(raw: string): void {
    const { tundra: _theirs, ...metadata } = this.parse(raw).metadata
    const next = { ...metadata, ...(this.doc.metadata.tundra ? { tundra: this.doc.metadata.tundra } : {}) } as NotebookMetadata
    if (isDeepStrictEqual(next, this.doc.metadata)) return
    this.doc = { ...this.doc, metadata: next }
    this.touch()
  }

  moveCell(cellId: string, direction: 'up' | 'down'): boolean {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return false
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1
    if (targetIdx < 0 || targetIdx >= this.doc.cells.length) return false
    const cells = [...this.doc.cells]
    const [item] = cells.splice(idx, 1)
    cells.splice(targetIdx, 0, item)
    this.doc = { ...this.doc, cells }
    this.touch()
    return true
  }

  setCellRunning(cellId: string, isRunning: boolean): void {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return
    this.pendingClears.delete(cellId)
    const cells = [...this.doc.cells]
    cells[idx] = { ...cells[idx], isRunning }
    this.doc = { ...this.doc, cells }
    this.emitChange()
  }

  setCellExecutionCount(cellId: string, executionCount: number | null): void {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return
    const cells = [...this.doc.cells]
    cells[idx] = { ...cells[idx], execution_count: executionCount }
    this.doc = { ...this.doc, cells }
    this.touch()
  }

  /** With `wait`, existing outputs stay until the next output replaces them. */
  clearCellOutputs(cellId: string, wait = false): void {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return
    if (wait) {
      this.pendingClears.add(cellId)
      return
    }
    this.pendingClears.delete(cellId)
    const cells = [...this.doc.cells]
    cells[idx] = { ...cells[idx], outputs: [] }
    this.doc = { ...this.doc, cells }
    this.touch()
  }

  clearAllOutputs(): void {
    this.pendingClears.clear()
    const cells = this.doc.cells.map((c) => ({
      ...c,
      outputs: [],
      execution_count: null
    }))
    this.doc = { ...this.doc, cells }
    this.touch()
  }

  updateDisplayData(
    displayId: string,
    data: Record<string, unknown>,
    metadata: Record<string, unknown> = {}
  ): string[] {
    const changed: string[] = []
    const cells = this.doc.cells.map((cell) => {
      if (!cell.outputs.some((o) => this.displayIds.get(o) === displayId)) return cell
      changed.push(cell.id)
      return {
        ...cell,
        outputs: cell.outputs.map((out) => {
          if (this.displayIds.get(out) !== displayId) return out
          const next = { ...out, data, metadata } as CellOutput
          this.displayIds.set(next, displayId)
          return next
        })
      }
    })
    if (!changed.length) return changed
    this.doc = { ...this.doc, cells }
    this.touch()
    return changed
  }

  appendCellOutput(cellId: string, output: CellOutput, displayId?: string): void {
    const idx = this.doc.cells.findIndex((c) => c.id === cellId)
    if (idx === -1) return
    if (displayId) this.displayIds.set(output, displayId)
    const cell = this.doc.cells[idx]
    // A cell turned into text has no output; a late print from its old run is dropped
    if (cell.cell_type !== 'code') return
    const outputs = this.pendingClears.delete(cellId) ? [] : [...cell.outputs]

    if (output.output_type === 'stream' && outputs.length > 0) {
      const last = outputs[outputs.length - 1]
      if (last.output_type === 'stream' && last.name === output.name) {
        const prevText = Array.isArray(last.text) ? last.text.join('') : last.text
        const nextText = Array.isArray(output.text) ? output.text.join('') : output.text
        const combined = prevText + nextText
        outputs[outputs.length - 1] = {
          ...last,
          text: combined.length > 200_000 ? combined.slice(-200_000) : combined
        }
        const cells = [...this.doc.cells]
        cells[idx] = { ...cell, outputs }
        this.doc = { ...this.doc, cells }
        this.touch()
        return
      }
    }

    outputs.push(output)
    const cells = [...this.doc.cells]
    cells[idx] = { ...cell, outputs }
    this.doc = { ...this.doc, cells }
    this.touch()
  }

  /** Differs once anything in the notebook changed. */
  stamp(): string {
    return `${this.disposed}:${this.loads}:${this.edits}:${this.doc.filePath ?? ''}`
  }

  /** Record a change that must reach the file. */
  private touch(): void {
    this.edits++
    if (!this.doc.dirty) this.doc = { ...this.doc, dirty: true }
    this.emitChange()
    this.scheduleAutosave()
  }

  private emitChange(): void {
    this.doc = { ...this.doc, revision: ++this.revision }
    if (!this.disposed) this.emit('change', this.doc)
  }
}
