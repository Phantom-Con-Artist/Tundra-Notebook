import { spawn } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { basename, dirname, join } from 'path'
import type { DisciplineSnapshot } from '@shared/discipline'
import type { NotebookDocument, PackageMap } from '@shared/types'

const TIMEOUT_MS = 30_000
const MARKS = { py: ['# tundra-export: ', ''], html: ['<!-- tundra-export: ', ' -->'], md: ['<!-- tundra-export: ', ' -->'] } as const
export type MarkedFormat = keyof typeof MARKS

const digest = (body: string): string => createHash('sha256').update(body).digest('hex').slice(0, 32)

/** True when the file is exactly what an earlier export wrote. */
export function isUntouchedExport(content: string, format: MarkedFormat = 'py'): boolean {
  if (!Object.hasOwn(MARKS, format)) return false
  const [open, close] = MARKS[format]
  const end = content.indexOf('\n')
  return end > 0 && content.slice(0, end) === `${open}${digest(content.slice(end + 1))}${close}`
}

export interface ExportRequest {
  doc: NotebookDocument
  snapshot: DisciplineSnapshot | null
  pythonPath: string
  scriptPath: string
}

/** A script from the notebook's cells, with the problems a reader should know about. */
export async function buildScript(r: ExportRequest): Promise<{ script: string; notes: string[]; pins: string[] }> {
  const { doc, snapshot } = r
  const notes: string[] = []
  let number = 0
  const numbers = new Map<string, number>()
  const counts = { stale: 0, error: 0, not_run: 0 }
  const cells = doc.cells.map((c) => {
    numbers.set(c.id, ++number)
    if (c.cell_type !== 'code') return { type: c.cell_type, source: c.source }
    const state = c.source.trim() ? snapshot?.states[c.id]?.state : undefined
    if (state === 'stale' || state === 'error' || state === 'not_run') counts[state]++
    const failed = c.outputs.find((o) => o.output_type === 'error')
    const note =
      state === 'stale'
        ? 'Changed since it last ran.'
        : state === 'error'
          ? `Failed when it last ran${failed && 'ename' in failed ? `: ${failed.ename}` : ''}.`
          : undefined
    return { type: c.cell_type, source: c.source, number, note }
  })
  if (counts.error) notes.push(`${counts.error} ${counts.error === 1 ? 'cell' : 'cells'} failed when last run; marked in the file.`)
  if (counts.stale) notes.push(`${counts.stale} ${counts.stale === 1 ? 'cell' : 'cells'} changed after running; marked in the file.`)
  if (counts.not_run) notes.push(`${counts.not_run} ${counts.not_run === 1 ? 'cell has' : 'cells have'} not run in this kernel.`)
  for (const [id, names] of Object.entries(snapshot?.sequence?.missing ?? {})) {
    for (const m of names) {
      const below = m.definedBelow ? numbers.get(m.definedBelow) : undefined
      notes.push(`Cell ${numbers.get(id) ?? '?'} uses ${m.name}, which ${below ? `only cell ${below}, below it, defines` : 'no cell defines'}.`)
    }
  }
  const heading = doc.cells.map((c) => (c.cell_type === 'markdown' ? /^#\s+(.+)$/m.exec(c.source)?.[1] : undefined)).find(Boolean)
  return run(r.pythonPath, r.scriptPath, '--export', {
    name: doc.name,
    title: heading?.replace(/[*_`]/g, ''),
    cells,
    notes,
    folder: doc.filePath ? dirname(doc.filePath) : null
  })
}

export interface RenameResult {
  cells: Array<{ id: string; source: string; count: number }>
  /** Anything here means nothing should be changed. */
  problems: string[]
  notes: string[]
}

/** Rename one name through the whole notebook, by scope. */
export function renameInCells(pythonPath: string, scriptPath: string, cells: Array<{ id: string; number: number; source: string }>, from: string, to: string): Promise<RenameResult> {
  return run(pythonPath, scriptPath, '--rename', { cells, old: from, new: to })
}

export function packageMap(pythonPath: string, scriptPath: string, modules: string[], folder: string | null): Promise<PackageMap> {
  return run(pythonPath, scriptPath, '--packages', { modules, folder })
}

function run<T>(pythonPath: string, scriptPath: string, flag: string, request: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    // -I: the notebook's folder must not be able to replace a module this uses
    const proc = spawn(pythonPath, ['-I', scriptPath, flag], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => proc.kill('SIGKILL'), TIMEOUT_MS)
    proc.stdout.setEncoding('utf8').on('data', (d: string) => (out += d))
    proc.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)))
    proc.stdin.on('error', () => {})
    proc.on('error', () => reject(new Error('Python could not be started.')))
    proc.on('close', () => {
      clearTimeout(timer)
      try {
        resolve(JSON.parse(out) as T)
      } catch {
        reject(new Error(`Python could not finish that. ${err.trim().split('\n').at(-1) ?? ''}`.trim()))
      }
    })
    proc.stdin.end(JSON.stringify(request))
  })
}

/** Where an export goes without asking. Null when that would replace someone's work. */
export async function freePath(notebookPath: string, ext = 'py'): Promise<string | null> {
  const path = join(dirname(notebookPath), `${basename(notebookPath).replace(/\.ipynb$/i, '')}.${ext}`)
  const stat = await fs.lstat(path).catch(() => null)
  if (!stat) return path
  if (!stat.isFile()) return null
  const content = await fs.readFile(path, 'utf8').catch(() => '')
  return isUntouchedExport(content, ext as MarkedFormat) ? path : null
}

export async function writeScript(path: string, script: string, format: MarkedFormat = 'py'): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.tundra-tmp-${randomUUID()}`)
  try {
    await fs.writeFile(tmp, `${MARKS[format][0]}${digest(script)}${MARKS[format][1]}\n${script}`, 'utf8')
    await fs.rename(tmp, path)
  } catch (e) {
    await fs.rm(tmp, { force: true })
    throw e
  }
}
