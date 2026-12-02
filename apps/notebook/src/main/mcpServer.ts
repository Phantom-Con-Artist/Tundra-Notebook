import { sayNote } from '@shared/kernel-notes'
import { EventEmitter } from 'events'
import http, { IncomingMessage, ServerResponse } from 'http'
import { randomUUID } from 'crypto'
import { dirname } from 'path'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { AgentActivity, AgentCellChange, AgentChange } from '@shared/agent'
import { BRIEFING, READ_ONLY_NOTE, READ_TOOLS } from '@shared/agent-briefing'
import type { CellState, DisciplineSnapshot } from '@shared/discipline'
import { lineDiff, type CellChange, type MergeChoice } from '@shared/history'
import { PackageListSchema, PythonVersionSchema } from '@shared/schemas/ipc'
import type { CellOutput, McpServerStatus, NotebookCell } from '@shared/types'
import { ExecutionCoordinator } from './services/execution-coordinator'
import { AgentRuns, type RunReport } from './services/agent-run'
import { applyBatch, BatchLog, searchCells, versionOf, type BatchOp } from './services/cell-batch'
import type { CellHistory } from './services/cell-history'
import type { RenameResult } from './services/export-service'
import { htmlText, keep, readOutputs, settle, type ImageContent, type Media } from './services/output-reader'
import { EMPTY, oldInputs, planFor } from '@shared/sequence'
import { doubts } from '@shared/export-marks'
import type { Arctic } from './services/arctic'
import type { GitDesk } from './services/git-desk'
import { around, buildFlow, flowMermaid, flowOutline } from '@shared/flow'
import { bytes } from '@shared/memory'
import { cleanNotebook, longestRising } from './services/notebook-clean'
import { hasConflictMarks } from './services/py-copy'
import type { Shot, ShotRequest } from './services/notebook-shot'
import { SessionManager, type NotebookSession } from './services/session-manager'
import { UvManager } from './uvManager'

/** All the text of an output, uncut: for paging and searching. */
function plainOutput(outputs: CellOutput[]): string {
  return outputs
    .map((o) => {
      if (o.output_type === 'stream') return settle(Array.isArray(o.text) ? o.text.join('') : o.text)
      if (o.output_type === 'error') return settle([...(o.traceback ?? []), ...(o.traceback?.length ? [] : [`${o.ename}: ${o.evalue}`])].join('\n'))
      const d = (o.data ?? {}) as Record<string, unknown>
      const get = (k: string): string => (Array.isArray(d[k]) ? (d[k] as string[]).join('') : typeof d[k] === 'string' ? (d[k] as string) : '')
      const kinds = Object.keys(d).filter((k) => !k.startsWith('text/'))
      return [get('text/markdown') || get('text/latex') || (/^<[\w.]+ object/.test(get('text/plain')) || !get('text/plain') ? htmlText(get('text/html')) : '') || get('text/plain'), kinds.length ? `[also: ${kinds.join(', ')}]` : ''].filter(Boolean).join('\n')
    })
    .join('\n')
}

function formatOutputsForMcp(outputs: CellOutput[]): string {
  return plainOutput(outputs).trim() || '(no output)'
}

const ACTIVITY: Record<string, AgentActivity['kind']> = {
  tundra_read_notebook: 'reading',
  tundra_list_cells: 'reading',
  tundra_read_cell: 'reading',
  tundra_insert_cell: 'adding',
  tundra_edit_cell: 'editing',
  tundra_delete_cell: 'deleting',
  tundra_set_cell_type: 'editing',
  tundra_move_cell: 'editing',
  tundra_edit_cells: 'editing',
  tundra_rename: 'editing',
  tundra_read_python: 'reading',
  tundra_apply_python: 'editing',
  tundra_git_status: 'reading',
  tundra_git_show: 'reading',
  tundra_git_branch: 'editing',
  tundra_git_merge: 'editing',
  tundra_git_set_aside: 'editing',
  tundra_git_bring_back: 'editing',
  tundra_undo_change: 'editing',
  tundra_search: 'reading',
  tundra_cell_history: 'reading',
  tundra_compare_versions: 'reading',
  tundra_restore_version: 'editing',
  tundra_run_cell: 'running',
  tundra_run_cells: 'running',
  tundra_wait: 'running',
  tundra_read_output: 'reading',
  tundra_screenshot_cell: 'reading',
  tundra_screenshot_notebook: 'reading',
  tundra_read_flow: 'reading',
  tundra_screenshot_flow: 'reading'
}

/** The notebook's own word for it. */
/** The screen's word on a cell's output beyond its state, for agents: old input, the kernel's notes, saved output. */
function doubtField(cells: NotebookCell[], snapshot: DisciplineSnapshot | null, id: string): { doubt?: string } {
  const d = doubts(cells, snapshot).get(id)
  return d ? { doubt: `${d.word}. ${d.say}` } : {}
}

const kindOf = (c: NotebookCell): 'code' | 'text' | 'raw' => (c.cell_type === 'markdown' ? 'text' : c.cell_type)

/** Every existing cell a call with several steps is about. */
function idsOf(args: Record<string, unknown>, cells: NotebookCell[]): string[] {
  const list = Array.isArray(args.steps) ? args.steps : Array.isArray(args.cells) ? args.cells : null
  if (!list) return []
  const ids = (list as Array<{ cellId?: string; index?: number }>).map((s) => s.cellId ?? (s.index !== undefined ? cells[s.index]?.id : undefined))
  return [...new Set(ids.filter((id): id is string => cells.some((c) => c.id === id)))].slice(0, 60)
}

/** Text that differs, by cell. Moving one cell past others is one move, not many. */
export function cellChanges(before: NotebookCell[], after: NotebookCell[]): AgentCellChange[] {
  const was = new Map(before.map((c, i) => [c.id, { c, i }]))
  const is = new Set(after.map((c) => c.id))
  const out: AgentCellChange[] = []
  const stay = after.filter((c) => was.has(c.id)).map((c) => c.id)
  const order = before.filter((c) => is.has(c.id)).map((c) => c.id)
  // The cell whose removal puts the rest back in order is the one that moved
  const one = stay.filter((id) => stay.filter((x) => x !== id).join() === order.filter((x) => x !== id).join()).slice(0, 1)
  const place = new Map(order.map((id, i) => [id, i]))
  const inOrder = new Set(longestRising(stay.map((id) => place.get(id)!)))
  const moved = new Set(stay.join() === order.join() ? [] : one.length ? one : stay.filter((id) => !inOrder.has(place.get(id)!)))
  after.forEach((c, i) => {
    const w = was.get(c.id)
    const base = { cellId: c.id, cellType: c.cell_type, number: i + 1, after: c.source }
    if (!w) out.push({ ...base, kind: 'added', before: '' })
    else if (w.c.source !== c.source || w.c.cell_type !== c.cell_type) out.push({ ...base, kind: 'changed', before: w.c.source })
    else if (moved.has(c.id)) out.push({ ...base, kind: 'moved', before: c.source })
  })
  for (const [i, c] of before.entries()) if (!is.has(c.id)) out.push({ cellId: c.id, cellType: c.cell_type, number: i + 1, kind: 'removed', before: c.source, after: '' })
  return out
}

const text = (value: unknown, isError = false) => ({
  ...(isError ? { isError: true as const } : {}),
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
})
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))


const IndexArg = z.number().int().min(0).optional().describe('0-based position (cell 1 is index 0). Prefer cellId: positions shift when cells are added or removed.')
const RefShape = { cellId: z.string().optional(), index: IndexArg }
const VersionArg = z.string().max(64).optional().describe('The version from your last read. Refused if the cell is different now.')
const Source = z.string().max(1_000_000)
const StepShape = { ...RefShape, version: z.string().max(64).optional().describe('The version from the last read. The whole change is refused if the cell is different now.') }
const BatchStepSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('edit'), ...StepShape, source: Source.describe('The whole new source') }),
  z.object({ op: z.literal('replace'), ...StepShape, find: Source, with: Source }).describe('Change one exact piece of text that occurs once in the cell'),
  z.object({ op: z.literal('insert'), ...StepShape, source: Source, cellType: z.enum(['code', 'markdown']).optional(), place: z.enum(['before', 'after']).optional() }).describe('Next to the given cell, or at the end when none is given'),
  z.object({ op: z.literal('delete'), ...StepShape }),
  z.object({ op: z.literal('move'), ...StepShape, place: z.enum(['before', 'after']), target: z.object(RefShape) }),
  z.object({ op: z.literal('type'), ...StepShape, cellType: z.enum(['code', 'markdown']) }),
  z.object({ op: z.literal('split'), ...StepShape, line: z.number().int().min(2).describe('The line that starts the new cell') }),
  z.object({ op: z.literal('merge'), ...StepShape, nextVersion: z.string().max(64).optional().describe('The version of the cell below, needed when version is given') }).describe('Merge the cell below into this one')
])

const MAX_PYTHON = 200_000
const MAX_DIFF = 4000
/** A small diff to read: changed lines only, with their signs. */
function shortDiff(before: string, after: string): string {
  const lines = lineDiff(before, after).filter((l) => l.kind !== 'same').map((l) => `${l.kind === 'add' ? '+' : '-'} ${l.text}`)
  const out = lines.join('\n')
  return out.length > MAX_DIFF ? `${out.slice(0, MAX_DIFF)}\n… shortened` : out || '(no difference)'
}

const MAX_CELL_OUTPUT = 1200

/** The notebook as an agent should first see it. */
export function describeNotebook(sess: NotebookSession, snapshot: DisciplineSnapshot | null): string {
  const doc = sess.store.getDocument()
  const numbers = new Map(doc.cells.map((c, i) => [c.id, i]))
  const code = doc.cells.filter((c) => c.cell_type === 'code' && c.source.trim())
  const prose = doc.cells.filter((c) => c.cell_type !== 'code').map((c) => c.source.trim()).join('\n')
  const empty = code.length === 0 && !/[^\s#].*\n.*\S/s.test(prose)
  const lines = [
    `Notebook: ${doc.name}${doc.filePath ? ` (${doc.filePath})` : ', not saved yet'}`,
    `Kernel: ${sess.kernelStatus}${sess.remote ? `, on ${sess.remote}, another machine. Files and packages are there, not here; the package tools work there.${sess.joined ? ' Its kernel is the person\'s own, shared with their notebook there.' : ''}` : ''}`,
    empty ? 'This notebook is EMPTY. Ask the person what they want to make.' : `${doc.cells.length} cells, ${code.length} with code.`
  ]
  // The same doubts the screen shows: old input, updated by another run, the kernel's notes, saved output
  const found = doubts(doc.cells, snapshot)
  doc.cells.forEach((c, i) => {
    const state = c.cell_type === 'code' ? (c.source.trim() || c.outputs.length ? (snapshot?.states[c.id]?.state ?? 'not_run') : 'empty') : c.cell_type
    const doubt = found.get(c.id)
    lines.push('', `Cell ${i + 1} (index ${i}, cellId ${c.id}, version ${versionOf(c)}) ${c.cell_type === 'code' ? `code, ${state}` : kindOf(c)}`, c.source || '(empty)')
    const uses = (snapshot?.sequence?.links ?? []).filter((l) => l.to === c.id)
    if (uses.length) lines.push(`uses: ${uses.map((l) => `${l.names.join(', ')} from cell ${numbers.get(l.from)! + 1}${l.status === 'old' ? ' (that cell ran again later)' : l.status === 'other' ? ' (but the kernel has it from another cell)' : ''}`).join('; ')}`)
    if (doubt && state === 'fresh') lines.push(`doubt: ${doubt.word}. ${doubt.say}`)
    for (const m of snapshot?.sequence?.missing[c.id] ?? []) {
      lines.push(`warning: uses ${m.name}, which ${m.definedBelow ? `is only defined below, in cell ${numbers.get(m.definedBelow)! + 1}` : 'no cell defines'}`)
    }
    // What the kernel itself reported, set against this code
    for (const n of snapshot?.kernel?.notes[c.id] ?? []) lines.push(`${n.level}: ${sayNote(n, (id) => (numbers.has(id) ? numbers.get(id)! + 1 : null))}`)
    if (c.outputs.length) {
      const out = formatOutputsForMcp(c.outputs)
      lines.push(`output${state === 'fresh' && !doubt ? '' : ' (may not match this code)'}:`, out.length > MAX_CELL_OUTPUT ? `${out.slice(0, MAX_CELL_OUTPUT)}\n… shortened; tundra_read_output has all of it, in pages, with its pictures` : out)
    }
  })
  const ghosts = snapshot?.kernel?.ghosts ?? []
  if (ghosts.length) {
    lines.push('', `The kernel holds names no cell makes now; running from the top would not make them: ${ghosts.map((g) => `${g.name} (${g.why === 'deleted' || !numbers.has(g.from) ? 'from a deleted cell' : `from an earlier version of cell ${numbers.get(g.from)! + 1}`})`).join(', ')}`)
  }
  return lines.join('\n')
}

/** Open notebooks git did not update, because the person changed or ran them meanwhile. */
const keptNote = (kept: string[]): { kept?: string } =>
  kept.length ? { kept: `${kept.join(', ')} kept ${kept.length === 1 ? 'its' : 'their'} open cells, changed or running meanwhile: the files on disk are the branch's, the open ${kept.length === 1 ? 'notebook is' : 'notebooks are'} not. The Git panel asks the person which to keep.` } : {}

/** Many times the largest notebook edit. */
const MAX_BODY = 32 * 1024 * 1024
const TOO_LARGE = Symbol('too large')

export class TundraMcpServer extends EventEmitter {
  private httpServer: http.Server | null = null
  private activity = 0
  /** Which key a caller holds decides what it may do, and nobody else holds either. */
  private readonly keys = { edit: randomUUID(), read: randomUUID() }
  private readonly modes = new Map<string, 'edit' | 'read'>()
  private base: string | null = null
  private readonly batches = new BatchLog()
  private readonly runs: AgentRuns
  private transports = new Map<string, StreamableHTTPServerTransport>()
  private status: McpServerStatus = {
    running: false,
    url: null,
    port: null,
    connectedClients: 0
  }

  constructor(
    private readonly sessions: SessionManager,
    private readonly coordinator: ExecutionCoordinator,
    private readonly uvManager: UvManager,
    private readonly discipline: (sessionId: string) => DisciplineSnapshot | null = () => null,
    private readonly history: CellHistory | null = null,
    private readonly renamer: ((sess: NotebookSession, from: string, to: string) => Promise<RenameResult>) | null = null,
    private readonly checker: ((sess: NotebookSession, source: string) => Promise<{ line: number; message: string } | null>) | null = null,
    private readonly waitingFor: (sessionId: string, cellId: string) => string | null = () => null,
    private readonly media: Media = {},
    private readonly settled: (sessionId: string) => Promise<DisciplineSnapshot | null> = async (id) => discipline(id),
    /** Draws cells as the person sees them. */
    private readonly shooter: ((r: Omit<ShotRequest, 'theme'> & { theme?: 'light' | 'dark' }) => Promise<Shot>) | null = null,
    /** Notebook to Python and back. */
    private readonly arctic: Pick<Arctic, 'convertToPy' | 'convertFromPy'> | null = null,
    private readonly desk: GitDesk | null = null
  ) {
    super()
    this.sessions.on('session_closed', (id: string) => this.runs.forget(id))
    this.runs = new AgentRuns({ coordinator, discipline: this.discipline, settled: this.settled, waitingFor: this.waitingFor, media: this.media })
  }

  urlFor(mode: 'edit' | 'read'): string | null {
    return this.base && `${this.base}?key=${this.keys[mode]}`
  }

  getStatus(): McpServerStatus {
    return this.status
  }

  private emitStatus(partial?: Partial<McpServerStatus>): void {
    this.status = {
      ...this.status,
      ...partial,
      connectedClients: this.transports.size
    }
    this.emit('status', this.status)
  }

  private recordToolCall(tool: string): void {
    this.emitStatus({
      lastToolCall: { tool, timestamp: Date.now() }
    })
  }

  private createMcpInstance(readOnly = false): McpServer {
    const server = new McpServer({
      name: 'tundra-notebook',
      version: '0.1.0'
    }, { instructions: readOnly ? `${BRIEFING}\n\n${READ_ONLY_NOTE}` : BRIEFING })
    const offered = server.tool.bind(server) as (...args: unknown[]) => unknown
    // The notebook this connection works in. The person may switch tabs or close it while the agent
    // works: then a call must not land in another notebook, but say so. Reading the notebook moves here
    let pinned: string | null = null
    const MOVES = new Set(['tundra_read_notebook', 'tundra_list_cells', 'tundra_get_notebook_info'])
    const ANYWHERE = new Set(['tundra_list_sessions', 'tundra_detect_gpu'])
    // Every call is announced as it starts and ends, so the cell can show it
    server.tool = ((name: string, ...rest: unknown[]) => {
      const handler = rest.at(-1) as (args: Record<string, unknown>, extra: unknown) => Promise<unknown>
      const seen = async (args: Record<string, unknown>, extra: unknown): Promise<unknown> => {
        const now = this.sessions.getActiveSession()
        if (!ANYWHERE.has(name)) {
          if (pinned && pinned !== now.sessionId && !MOVES.has(name)) {
            const was = this.sessions.getSession(pinned)
            return text(
              was
                ? `The person switched notebooks: you were working in ${was.store.getDocument().name}, and ${now.store.getDocument().name} is in front now. Nothing was done. Call tundra_read_notebook to work in the one in front, or ask the person to switch back.`
                : `The notebook you were working in was closed. Nothing was done. Call tundra_read_notebook to see the one in front.`,
              true
            )
          }
          pinned = now.sessionId
        }
        return announced(args, extra)
      }
      const announced = async (args: Record<string, unknown>, extra: unknown): Promise<unknown> => {
        const kind = ACTIVITY[name]
        if (!kind) return handler(args, extra)
        const sess = this.sessions.getActiveSession()
        const cell = resolveCell(args.cellId as string | undefined, args.index as number | undefined)
        const id = ++this.activity
        const tell = (phase: 'start' | 'end', cellId: string | null): void => {
          this.emit('activity', { id, sessionId: sess.sessionId, cellId, kind, phase } satisfies AgentActivity)
        }
        const at = kind === 'adding' ? null : (cell?.id ?? null)
        const many = idsOf(args, sess.store.getDocument().cells)
        if (many.length) many.forEach((m) => tell('start', m))
        else tell('start', at)
        const known = new Map(sess.store.getDocument().cells.map((c) => [c.id, c]))
        try {
          const before = new Set(sess.store.getDocument().cells.map((c) => c.id))
          const result = await handler(args, extra)
          // A new cell has no id until it exists
          if (name === 'tundra_rename' || name === 'tundra_undo_change' || name === 'tundra_apply_python') {
            for (const c of sess.store.getDocument().cells) {
              if (c.metadata.tundra?.lastEditedBy === `mcp:${name}` && !many.includes(c.id) && c !== known.get(c.id)) tell('start', c.id)
            }
          }
          if (kind === 'adding') tell('start', sess.store.getDocument().cells.find((c) => !before.has(c.id))?.id ?? null)
          return result
        } finally {
          // A preview changes nothing; what changed meanwhile is the person's, unless the agent's tool wrote it
          if (kind !== 'reading' && kind !== 'running' && args.preview !== true && args.apply !== false) {
            const doc = sess.store.getDocument()
            const byId = new Map(doc.cells.map((c) => [c.id, c]))
            // Git and restoring a version replace the notebook whole, with text no tool wrote
            const wholeDoc = /^tundra_(git_|restore_version|python_to_cells)/.test(name)
            const changes = cellChanges([...known.values()], doc.cells).filter(
              (ch) => wholeDoc || (ch.kind !== 'changed' && ch.kind !== 'added') || byId.get(ch.cellId)?.metadata.tundra?.lastEditedBy?.startsWith('mcp:')
            )
            if (changes.length) this.emit('change', { sessionId: sess.sessionId, notebookId: doc.id, tool: name, changes } satisfies AgentChange)
          }
          tell('end', at)
        }
      }
      const reads = (READ_TOOLS as readonly string[]).includes(name)
      const hints = { readOnlyHint: reads, destructiveHint: /delete|restore|edit_cells|apply_python/.test(name), idempotentHint: reads, openWorldHint: name === 'tundra_install_packages' }
      return offered(name, ...rest.slice(0, -1), hints, seen)
    }) as typeof server.tool
    if (readOnly) {
      // Tools that change or run anything are never offered in Ask mode
      const all = server.tool.bind(server) as (...args: unknown[]) => unknown
      const some = (name: string, ...rest: unknown[]): unknown =>
        (READ_TOOLS as readonly string[]).includes(name) ? all(name, ...rest) : undefined
      server.tool = some as typeof server.tool
    }

    const active = () => this.sessions.getActiveSession()

    const resolveCell = (cellId?: string, index?: number, sess = active()) => {
      const { store } = sess
      if (cellId) return store.getCell(cellId)
      if (typeof index === 'number') return store.getCellByIndex(index)
      return undefined
    }

    const numberOf = (id: string, sess = active()): number => sess.store.getDocument().cells.findIndex((c) => c.id === id) + 1

    /** What an agent needs after writing: does it parse, what is it now, and what does it feed. */
    const after = async (id: string) => {
      const sess = active()
      const cell = sess.store.getCell(id)
      if (!cell) return { id }
      const broken = cell.cell_type === 'code' && cell.source.trim() && this.checker ? await this.checker(sess, cell.source).catch(() => null) : null
      const links = (await this.settled(sess.sessionId))?.sequence?.links ?? []
      const usedBy = [...new Set(links.filter((l) => l.from === id).map((l) => `cell ${numberOf(l.to, sess)}`))]
      return {
        cell: numberOf(id, sess),
        id,
        kind: kindOf(cell),
        version: versionOf(cell),
        ...(cell.cell_type === 'code' ? (broken ? { syntaxError: broken } : { parses: true }) : {}),
        ...(usedBy.length ? { usedBy } : {}),
        ...(cell.cell_type === 'code' ? { next: broken ? 'Fix the syntax before running.' : 'Not run yet: its old output, if any, is no longer true.' } : {})
      }
    }

    server.tool(
      'tundra_read_notebook',
      'Read the whole active notebook: every cell with its source, state (fresh, stale, error, not_run), what it uses from other cells, and a short form of its output. Call this first.',
      {},
      async () => {
        this.recordToolCall('tundra_read_notebook')
        const sess = active()
        return { content: [{ type: 'text', text: describeNotebook(sess, await this.settled(sess.sessionId)) }] }
      }
    )

    server.tool(
      'tundra_list_sessions',
      'List all open Tundra Notebook sessions and their independent kernel states.',
      {},
      async () => {
        this.recordToolCall('tundra_list_sessions')
        const summaries = this.sessions.listSummaries((sid) =>
          this.coordinator.getQueuedCount(sid)
        )
        return {
          content: [{ type: 'text', text: JSON.stringify(summaries, null, 2) }]
        }
      }
    )

    server.tool(
      'tundra_get_notebook_info',
      'Get metadata, Tundra runtime info, and kernel status of the currently active Tundra Notebook (.ipynb).',
      {},
      async () => {
        this.recordToolCall('tundra_get_notebook_info')
        const sess = active()
        const doc = sess.store.getDocument()
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  sessionId: sess.sessionId,
                  name: doc.name,
                  filePath: doc.filePath,
                  dirty: doc.dirty,
                  cellCount: doc.cells.length,
                  kernelStatus: sess.kernelStatus,
                  activePythonPath: sess.pythonPath,
                  tundraMetadata: doc.metadata.tundra
                },
                null,
                2
              )
            }
          ]
        }
      }
    )

    server.tool(
      'tundra_get_metadata',
      'Read Tundra-specific notebook metadata (environment, kernel, AI settings) stored in metadata.tundra.',
      {},
      async () => {
        this.recordToolCall('tundra_get_metadata')
        const doc = active().store.getDocument()
        return {
          content: [
            { type: 'text', text: JSON.stringify(doc.metadata.tundra ?? {}, null, 2) }
          ]
        }
      }
    )

    server.tool(
      'tundra_update_metadata',
      'Update Tundra-specific notebook metadata (e.g. gpuMode, autoSaveOnMcpEdit, lastHookedCli).',
      {
        gpuMode: z.enum(['auto', 'cpu']).optional(),
        autoSaveOnMcpEdit: z.boolean().optional(),
        lastHookedCli: z.string().optional()
      },
      async ({ gpuMode, autoSaveOnMcpEdit, lastHookedCli }) => {
        this.recordToolCall('tundra_update_metadata')
        const store = active().store
        const current = store.getDocument().metadata.tundra
        const updated = store.updateTundraMetadata(
          {
            ...(gpuMode && current
              ? { environment: { ...current.environment, gpuMode } }
              : {}),
            ...(typeof autoSaveOnMcpEdit === 'boolean' || lastHookedCli
              ? {
                  ai: {
                    autoSaveOnMcpEdit:
                      autoSaveOnMcpEdit ?? current?.ai.autoSaveOnMcpEdit ?? false,
                    lastHookedCli: lastHookedCli ?? current?.ai.lastHookedCli
                  }
                }
              : {})
          },
          true
        )
        return {
          content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }]
        }
      }
    )

    server.tool(
      'tundra_list_cells',
      'A short list of the cells: number, id, kind, state, version and first line. Use it to find your place; tundra_read_notebook has the sources.',
      {},
      async () => {
        this.recordToolCall('tundra_list_cells')
        const sess = active()
        const snapshot = await this.settled(sess.sessionId)
        const doc = sess.store.getDocument()
        const states = snapshot?.states
        const found = doubts(doc.cells, snapshot)
        const summary = doc.cells.map((cell, index) => ({
          cell: index + 1,
          index,
          id: cell.id,
          kind: kindOf(cell),
          version: versionOf(cell),
          ...(cell.cell_type === 'code' ? { state: cell.source.trim() || cell.outputs.length ? (states?.[cell.id]?.state ?? 'not_run') : 'empty', hasOutput: cell.outputs.length > 0 } : {}),
          ...(found.get(cell.id) ? { doubt: `${found.get(cell.id)!.word}. ${found.get(cell.id)!.say}` } : {}),
          firstLine: cell.source.trim().split('\n')[0].slice(0, 100)
        }))
        return {
          content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }]
        }
      }
    )

    server.tool(
      'tundra_read_cell',
      'Read one cell in full, code or text: its kind, number, source, state, and for code its outputs.',
      {
        cellId: z.string().optional(),
        index: z.number().int().min(0).optional()
      },
      async ({ cellId, index }) => {
        this.recordToolCall('tundra_read_cell')
        // One notebook for the whole call, and its states with every edit so far in them
        const sess = active()
        const cell = resolveCell(cellId, index, sess)
        if (!cell) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Cell not found.' }]
          }
        }
        const snapshot = await this.settled(sess.sessionId)
        const outputsText = cell.cell_type === 'code' ? formatOutputsForMcp(cell.outputs) : ''
        const MAX_READ = 20_000
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  cell: numberOf(cell.id, sess),
                  id: cell.id,
                  kind: kindOf(cell),
                  version: versionOf(cell),
                  state: cell.cell_type === 'code' ? (snapshot?.states[cell.id]?.state ?? 'not_run') : undefined,
                  // What the screen says about this output beyond its state: old input, the kernel's notes, saved output
                  ...doubtField(sess.store.getDocument().cells, snapshot, cell.id),
                  execution_count: cell.execution_count,
                  tundra: cell.metadata.tundra,
                  source: cell.source,
                  // Text cells have no output; saying so beats an empty string
                  ...(cell.cell_type === 'code'
                    ? outputsText.length > MAX_READ
                      ? { outputsText: `${outputsText.slice(0, MAX_READ)}\n… shortened; tundra_read_output has all of it in pages, with its pictures`, outputCut: outputsText.length - MAX_READ }
                      : { outputsText }
                    : { note: 'Text cell: the source is Markdown. It cannot be run.' })
                },
                null,
                2
              )
            }
          ]
        }
      }
    )

    server.tool(
      'tundra_insert_cell',
      'Insert a new cell: code (Python), or text (cellType markdown, for headings, prose and $math$). Place it by a cell (anchor and place), which stays right when the person adds or removes cells; or by index; or at the end.',
      {
        anchor: z.string().optional().describe('cellId of the cell to put it next to'),
        place: z.enum(['before', 'after']).default('after').describe('Before or after the anchor'),
        index: z.number().int().min(0).optional().describe('0-based index, when there is no anchor; defaults to the end'),
        cellType: z.enum(['code', 'markdown']).default('code'),
        source: z.string().default('')
      },
      async ({ anchor, place, index, cellType, source }) => {
        this.recordToolCall('tundra_insert_cell')
        const store = active().store
        const doc = store.getDocument()
        const at = anchor === undefined ? -1 : doc.cells.findIndex((c) => c.id === anchor)
        if (anchor !== undefined && at < 0) return text('The anchor cell is not in the notebook now; it may have been deleted. Read the notebook again.', true)
        const targetIndex = anchor !== undefined ? at + (place === 'after' ? 1 : 0) : typeof index === 'number' ? index : doc.cells.length
        const cell = store.insertCell(targetIndex, cellType, source, 'mcp:tundra_insert_cell')
        // Where it really went: past the end means at the end
        const placed = store.getDocument().cells.findIndex((c) => c.id === cell.id)
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ inserted: true, index: placed, ...(await after(cell.id)) })
            }
          ]
        }
      }
    )

    server.tool(
      'tundra_edit_cell',
      'Replace the source of an existing cell, code or text. Its kind stays the same; use tundra_set_cell_type to change that.',
      {
        ...RefShape,
        source: Source,
        version: VersionArg
      },
      async ({ cellId, index, source, version }) => {
        this.recordToolCall('tundra_edit_cell')
        const cell = resolveCell(cellId, index)
        if (!cell) {
          return { isError: true, content: [{ type: 'text', text: 'Cell not found.' }] }
        }
        if (version !== undefined && version !== versionOf(cell)) return text(`Cell ${numberOf(cell.id)} changed since you read it, so nothing was written. Read it again.`, true)
        active().store.updateCellSource(cell.id, source, 'mcp:tundra_edit_cell')
        return {
          content: [{ type: 'text', text: JSON.stringify({ updated: true, ...(await after(cell.id)) }) }]
        }
      }
    )

    server.tool(
      'tundra_delete_cell',
      'Delete a cell from the active Tundra Notebook. Pass the version from your last read, so a cell the person changed meanwhile is not lost.',
      { ...RefShape, version: VersionArg },
      async ({ cellId, index, version }) => {
        this.recordToolCall('tundra_delete_cell')
        const cell = resolveCell(cellId, index)
        if (!cell) {
          return { isError: true, content: [{ type: 'text', text: 'Cell not found.' }] }
        }
        if (version !== undefined && version !== versionOf(cell)) return text(`Cell ${numberOf(cell.id)} changed since you read it, so it was not deleted. Read it again.`, true)
        active().store.deleteCell(cell.id)
        return {
          content: [{ type: 'text', text: JSON.stringify({ deleted: true, id: cell.id }) }]
        }
      }
    )

    server.tool(
      'tundra_set_cell_type',
      'Change what kind of cell it is: code (Python) or markdown (text). The source is kept; turning code into text discards its output.',
      { ...RefShape, cellType: z.enum(['code', 'markdown']), version: VersionArg },
      async ({ cellId, index, cellType, version }) => {
        this.recordToolCall('tundra_set_cell_type')
        const cell = resolveCell(cellId, index)
        if (!cell) return { isError: true, content: [{ type: 'text', text: 'Cell not found.' }] }
        if (version !== undefined && version !== versionOf(cell)) return text(`Cell ${numberOf(cell.id)} changed since you read it, so nothing was changed. Read it again.`, true)
        if (cell.cell_type !== cellType) active().store.updateCellType(cell.id, cellType)
        return { content: [{ type: 'text', text: JSON.stringify({ id: cell.id, kind: cellType === 'code' ? 'code' : 'text' }) }] }
      }
    )

    server.tool(
      'tundra_move_cell',
      'Move a cell, code or text: next to another cell (anchor and place), which stays right when the person adds or removes cells; or to toIndex (0-based). A cell must come after the cells whose names it uses.',
      {
        ...RefShape,
        anchor: z.string().optional().describe('cellId of the cell to put it next to'),
        place: z.enum(['before', 'after']).default('after').describe('Before or after the anchor'),
        toIndex: z.number().int().min(0).optional().describe('0-based position it should have afterwards, when there is no anchor'),
        version: VersionArg
      },
      async ({ cellId, index, anchor, place, toIndex, version }) => {
        this.recordToolCall('tundra_move_cell')
        const cell = resolveCell(cellId, index)
        if (!cell) return { isError: true, content: [{ type: 'text', text: 'Cell not found.' }] }
        if (version !== undefined && version !== versionOf(cell)) return text(`Cell ${numberOf(cell.id)} changed since you read it, so it was not moved. Read it again.`, true)
        if (anchor === undefined && toIndex === undefined) return text('Say where: anchor (a cellId) and place, or toIndex.', true)
        if (anchor === cell.id) return text('A cell cannot be moved next to itself.', true)
        const { store } = active()
        const cells = store.getDocument().cells.filter((c) => c.id !== cell.id)
        const at = anchor === undefined ? -1 : cells.findIndex((c) => c.id === anchor)
        if (anchor !== undefined && at < 0) return text('The anchor cell is not in the notebook now; it may have been deleted. Read the notebook again.', true)
        cells.splice(anchor !== undefined ? at + (place === 'after' ? 1 : 0) : Math.min(toIndex!, cells.length), 0, cell)
        store.replaceCells(cells)
        return { content: [{ type: 'text', text: JSON.stringify({ moved: true, id: cell.id, cell: cells.indexOf(cell) + 1 }) }] }
      }
    )

    /** Put a finished change in place as one, and say what it did and what it made out of date. */
    const commitBatch = (sess: NotebookSession, next: NotebookCell[], tool: string) => {
      const before = sess.store.getDocument().cells
      const was = new Map(before.map((c) => [c.id, c]))
      const changeId = this.batches.record(sess.sessionId, sess.store.getDocument().id, before, next)
      sess.store.replaceCells(next)
      const links = this.discipline(sess.sessionId)?.sequence?.links ?? []
      const changed = next.filter((c) => was.get(c.id) !== c)
      const reach = new Set<string>()
      const queue = changed.map((c) => c.id)
      while (queue.length) {
        const at = queue.pop()!
        for (const l of links) if (l.from === at && !reach.has(l.to)) { reach.add(l.to); queue.push(l.to) }
      }
      return {
        tool,
        changeId,
        cells: changed.map((c) => ({ cell: next.indexOf(c) + 1, id: c.id, kind: kindOf(c), version: versionOf(c), ...(was.has(c.id) ? { diff: shortDiff(was.get(c.id)!.source, c.source) } : { added: true }) })),
        removed: before.filter((c) => !next.some((n) => n.id === c.id)).map((c) => c.id),
        usedBy: [...reach].filter((id) => !changed.some((c) => c.id === id) && next.some((c) => c.id === id)).map((id) => `cell ${next.findIndex((c) => c.id === id) + 1}`),
        undo: `tundra_undo_change with changeId ${changeId}`
      }
    }

    server.tool(
      'tundra_edit_cells',
      'Change several cells at once, code or text, all or nothing: edit, replace, insert, delete, move, type, split, merge. Cells are named as they are before the change. Pass each version from your last read, so a cell the person changed meanwhile is never overwritten. preview shows the result without changing anything.',
      { steps: z.array(BatchStepSchema).min(1).max(200), preview: z.boolean().default(false) },
      async ({ steps, preview }) => {
        this.recordToolCall('tundra_edit_cells')
        const sess = active()
        const before = sess.store.getDocument().cells
        try {
          const result = applyBatch(before, steps as BatchOp[], 'mcp:tundra_edit_cells')
          if (!result.touched.length && !result.removed.length) return text('Nothing would change.')
          if (preview) {
            const was = new Map(before.map((c) => [c.id, c.source]))
            return text({
              preview: true,
              cells: result.cells.filter((c) => result.touched.includes(c.id)).map((c) => ({ cell: result.cells.indexOf(c) + 1, kind: kindOf(c), diff: shortDiff(was.get(c.id) ?? '', c.source) })),
              removed: result.removed
            })
          }
          const done = commitBatch(sess, result.cells, 'tundra_edit_cells')
          const broken = await Promise.all(result.cells.filter((c) => result.touched.includes(c.id) && c.cell_type === 'code' && c.source.trim()).map(async (c) => ({ cell: result.cells.indexOf(c) + 1, problem: await this.checker?.(sess, c.source).catch(() => null) })))
          const bad = broken.filter((x) => x.problem)
          return text({ ...done, ...(bad.length ? { syntaxErrors: bad } : {}) })
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    /** What the whole notebook says now, so that Python read earlier is never put over newer cells. */
    const wholeVersion = (cells: NotebookCell[]): string => versionOf({ cell_type: 'raw', source: cells.map((c) => `${c.id} ${versionOf(c)}`).join('\n') })
    const unsupported = (): ReturnType<typeof text> => text('Conversion is not available here.', true)

    server.tool(
      'tundra_read_python',
      'The notebook, or part of it, as one Python file: code cells as code, text cells as comments, "# %%" between them. No output. Optional; good for reading code straight through. Read the whole notebook with ids and commented magics to get a version, which tundra_apply_python needs.',
      {
        fromIndex: z.number().int().min(0).default(0),
        toIndex: z.number().int().min(0).optional().describe('The last cell, included'),
        ids: z.boolean().default(true).describe('Cell ids and tags in the headers'),
        magics: z.enum(['comment', 'keep']).default('comment').describe('comment makes %, %% and ! lines comments, so the file is valid Python')
      },
      async ({ fromIndex, toIndex, ids, magics }) => {
        this.recordToolCall('tundra_read_python')
        if (!this.arctic) return unsupported()
        const { store } = active()
        const { cells } = store.getDocument()
        const nb = JSON.parse(cleanNotebook(store.serializeDocument())) as { cells: Array<{ metadata: { tundra?: unknown } }>; metadata: unknown }
        nb.cells = nb.cells.slice(fromIndex, toIndex === undefined ? undefined : toIndex + 1)
        if (!nb.cells.length) return text(cells.length ? 'There is no cell at that index.' : 'This notebook has no cells.', true)
        const whole = nb.cells.length === cells.length
        nb.metadata = {}
        for (const c of nb.cells) delete c.metadata.tundra
        try {
          const r = await this.arctic.convertToPy(JSON.stringify(nb), { metadataPolicy: ids ? 'all' : 'none', magicPolicy: magics === 'keep' ? 'preserve' : 'comment' })
          const cut = r.text.length > MAX_PYTHON
          return text({
            ...(whole && ids && magics === 'comment' && !cut ? { version: wholeVersion(cells) } : {}),
            ...(r.notes.length ? { notes: r.notes } : {}),
            ...(cut ? { shortened: `Only the first ${MAX_PYTHON} characters. Read fewer cells with fromIndex and toIndex.` } : {}),
            python: r.text.slice(0, MAX_PYTHON)
          })
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    const MAX_FROM_PYTHON = 4_000_000
    server.tool(
      'tundra_python_to_cells',
      'Show which notebook cells a piece of Python would become. "# %%" starts a cell, "# %% [markdown]" a text cell. Nothing in the notebook changes. Optional; for checking a script before adding it.',
      { python: z.string().min(1).max(MAX_FROM_PYTHON) },
      async ({ python }) => {
        this.recordToolCall('tundra_python_to_cells')
        if (!this.arctic) return unsupported()
        try {
          const r = await this.arctic.convertFromPy(python)
          const cells = active().store.readCells(r.text)
          return text({
            count: cells.length,
            ...(hasConflictMarks(python) ? { conflict: 'This text holds merge conflict marks.' } : {}),
            ...(r.notes.length ? { notes: r.notes } : {}),
            ...(cells.length > 300 ? { shortened: 'Only the first 300 cells.' } : {}),
            cells: cells.slice(0, 300).map((c) => ({ kind: kindOf(c), source: c.source }))
          })
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    server.tool(
      'tundra_apply_python',
      'Replace the notebook with edited Python from tundra_read_python. Cells are matched by the id in their header; a header without an id is a new cell, and a missing cell is deleted. Output is kept. A comment like "# !ls" or "# %time" becomes a live line again. Use preview first. For a few cells, tundra_edit_cells is safer.',
      { python: z.string().max(MAX_FROM_PYTHON), version: z.string().max(64).describe('From tundra_read_python'), preview: z.boolean().default(false) },
      async ({ python, version, preview }) => {
        this.recordToolCall('tundra_apply_python')
        if (!this.arctic) return unsupported()
        const sess = active()
        try {
          if (hasConflictMarks(python)) return text('This text holds merge conflict marks. Resolve them first.', true)
          const r = await this.arctic.convertFromPy(python)
          if (sess.store.disposed) return text('The notebook was closed meanwhile. Nothing was changed.', true)
          const before = sess.store.getDocument().cells
          if (wholeVersion(before) !== version) return text('The notebook changed since you read it. Read it again, then retry. Nothing was changed.', true)
          const was = new Map(before.map((c) => [c.id, c]))
          const next = sess.store.readCells(r.text).map((c): NotebookCell => {
            const old = was.get(c.id)
            const own = { ...(old?.metadata.tundra ?? {}) }
            const same = old && old.source === c.source && old.cell_type === c.cell_type
            if (same && JSON.stringify({ ...old.metadata, tundra: 0 }) === JSON.stringify({ ...c.metadata, tundra: 0 })) return old
            const stays = old?.cell_type === 'code' && c.cell_type === 'code'
            return {
              ...c,
              outputs: stays ? old.outputs : [],
              execution_count: stays ? old.execution_count : null,
              ...(old?.extra ? { extra: old.extra } : {}),
              metadata: { ...c.metadata, tundra: { ...own, ...(same ? {} : { lastEditedBy: 'mcp:tundra_apply_python' }) } }
            }
          })
          if (!next.length) return text('That text holds no cells. To empty a notebook, delete its cells.', true)
          const changes = cellChanges(before, next)
          if (!changes.length && next.every((c, i) => c === before[i])) return text('Nothing would change.')
          if (preview) {
            return text({ preview: true, ...(r.notes.length ? { notes: r.notes } : {}), changes: changes.map((c) => ({ kind: c.kind, cell: c.number, diff: shortDiff(c.before, c.after) })) })
          }
          const done = commitBatch(sess, next, 'tundra_apply_python')
          const broken = await Promise.all(next.filter((c) => was.get(c.id) !== c && c.cell_type === 'code' && c.source.trim()).map(async (c) => ({ cell: next.indexOf(c) + 1, problem: await this.checker?.(sess, c.source).catch(() => null) })))
          const bad = broken.filter((x) => x.problem)
          return text({ ...done, ...(r.notes.length ? { notes: r.notes } : {}), ...(bad.length ? { syntaxErrors: bad } : {}) })
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    const git = async (tool: string, work: (desk: GitDesk, sess: NotebookSession) => Promise<unknown>) => {
      this.recordToolCall(tool)
      if (!this.desk) return text('Git is not available here.', true)
      try {
        return text(await work(this.desk, active()))
      } catch (err) {
        return text(message(err), true)
      }
    }
    const brief = (changes: CellChange[], now?: NotebookCell[]) =>
      changes.slice(0, 100).map((c) => {
        const at = now ? now.findIndex((x) => x.id === c.cellId) + 1 : 0
        return { kind: c.kind, ...(at ? { cell: at } : {}), ...(c.kind === 'moved' ? {} : { diff: shortDiff(c.before, c.after) }) }
      })
    const Pick = { pick: z.enum(['ours', 'theirs', 'both', 'text']).describe('ours is the branch in use, or the notebook now; text means the text given'), text: Source.optional() }
    const choiceOf = (c: { pick: 'ours' | 'theirs' | 'both' | 'text'; text?: string }): MergeChoice => (c.pick === 'text' ? { pick: 'text', text: c.text ?? '' } : { pick: c.pick })

    server.tool(
      'tundra_git_status',
      'Git for this notebook: the branch in use, cells that differ from the last commit, all branches, changes set aside, and the latest versions.',
      { versions: z.number().int().min(0).max(100).default(10) },
      ({ versions }) =>
        git('tundra_git_status', async (desk, sess) => {
          const s = await desk.status(sess)
          if (!s.root) return { repository: false, note: 'This notebook is not in a repository. The person can create one in the Git panel.' }
          const [all, aside, log] = await Promise.all([desk.branches(sess), desk.asides(sess), desk.log(sess)])
          return {
            branch: s.branch,
            file: s.file,
            committed: s.tracked,
            ...(s.blocked ? { blocked: s.blocked } : {}),
            ...(s.outside ? { outside: `${s.file} was changed outside Tundra (${s.outside.kind}). Ask the person to settle it in the Git panel.` } : {}),
            changes: brief(s.changes, sess.store.getDocument().cells),
            branches: all.map((b) => ({ name: b.name, inUse: b.current, lastCommit: b.message })),
            setAside: aside.map((x) => ({ hash: x.hash, message: x.message })),
            versions: log.slice(0, versions)
          }
        })
    )

    server.tool('tundra_git_show', 'How one commit changed the cells of this notebook.', { hash: z.string().regex(/^[0-9a-f]{40,64}$/) }, ({ hash }) =>
      git('tundra_git_show', async (desk, sess) => ({ changes: brief(await desk.changesIn(sess, hash)) }))
    )

    server.tool('tundra_git_commit', 'Commit this notebook, only when the person asks. Code and text are kept, not output. No other file is committed and nothing is sent anywhere.', { message: z.string().trim().min(1).max(4000) }, ({ message: said }) =>
      git('tundra_git_commit', async (desk, sess) => {
        const c = await desk.commit(sess, said)
        return { committed: c.hash, message: c.message }
      })
    )

    server.tool(
      'tundra_git_branch',
      'Create a branch from here and use it, or switch to another, only when the person asks. Open notebooks follow. Refused when work is not committed.',
      { action: z.enum(['create', 'switch']), name: z.string().min(1).max(200) },
      ({ action, name }) =>
        git('tundra_git_branch', async (desk, sess) => {
          const kept = action === 'create' ? (await desk.createBranch(sess, name), []) : await desk.switchBranch(sess, name)
          return { branch: name, ...keptNote(kept), next: 'Read the notebook again: its cells may be different now.' }
        })
    )

    server.tool(
      'tundra_git_merge',
      'Merge a branch into the one in use. The first call only shows what would happen and the cells to choose between. Show those to the person, then call with apply, the same head and other, and a choice for each.',
      {
        name: z.string().min(1).max(200),
        apply: z.boolean().default(false),
        head: z.string().max(64).optional(),
        other: z.string().max(64).optional(),
        choices: z.array(z.object({ file: z.string(), cellId: z.string(), ...Pick })).max(500).default([])
      },
      ({ name, apply, head, other, choices }) =>
        git('tundra_git_merge', async (desk, sess) => {
          const chosen: Record<string, Record<string, MergeChoice>> = Object.create(null)
          for (const c of choices) (chosen[c.file] ??= Object.create(null))[c.cellId] = choiceOf(c)
          if (!apply) {
            const p = await desk.previewMerge(sess, name, chosen)
            return p.kind === 'nothing' ? { nothing: 'There is nothing to merge.' } : { ...p, next: p.others.length ? 'Files that are not notebooks conflict. Only a terminal can merge these.' : p.conflicts.length ? 'Ask the person about each cell.' : 'Call again with apply, head and other.' }
          }
          if (!head || !other) throw new Error('Pass head and other from the first call.')
          const kept = await desk.merge(sess, name, chosen, head, other)
          return { merged: name, ...keptNote(kept), next: 'Read the notebook again: its cells may be different now.' }
        })
    )

    server.tool('tundra_git_set_aside', 'Put changes that are not committed away as a git stash, so the notebook is as committed. Only when the person asks.', { message: z.string().max(200).default('') }, ({ message: said }) =>
      git('tundra_git_set_aside', async (desk, sess) => {
        await desk.setAside(sess, said)
        return { setAside: true, next: 'tundra_git_bring_back returns them.' }
      })
    )

    server.tool(
      'tundra_git_bring_back',
      'Merge changes that were set aside into the notebook. Answers with the cells to choose between when they meet newer work.',
      { hash: z.string().regex(/^[0-9a-f]{40,64}$/), choices: z.array(z.object({ cellId: z.string(), ...Pick })).max(500).default([]) },
      ({ hash, choices }) =>
        git('tundra_git_bring_back', async (desk, sess) => {
          const left = await desk.bringBack(sess, hash, Object.assign(Object.create(null), Object.fromEntries(choices.map((c) => [c.cellId, choiceOf(c)]))))
          return left.length ? { back: false, conflicts: left } : { back: true, next: 'Read the notebook again.' }
        })
    )

    server.tool(
      'tundra_rename',
      'Rename a variable, function, class or import alias through the whole notebook. It follows scope, so locals, parameters, attributes, keyword arguments and text are left alone. Nothing changes if any place cannot be renamed safely.',
      { from: z.string().min(1).max(200), to: z.string().min(1).max(200), preview: z.boolean().default(false) },
      async ({ from, to, preview }) => {
        this.recordToolCall('tundra_rename')
        const sess = active()
        if (!this.renamer) return text('Renaming is not available.', true)
        try {
          const read = sess.store.getDocument().cells
          const r = await this.renamer(sess, from, to)
          if (sess.store.disposed) return text('The notebook was closed meanwhile. Nothing was changed.', true)
          if (r.problems.length) return text({ renamed: false, problems: r.problems, notes: r.notes }, true)
          if (!r.cells.length) return text(`No code uses the name ${from}.`, true)
          const now = sess.store.getDocument().cells
          const bySource = new Map(r.cells.map((c) => [c.id, c.source]))
          // The person may have typed while this was worked out
          if (r.cells.some((c) => now.find((x) => x.id === c.id)?.source !== read.find((x) => x.id === c.id)?.source)) {
            return text('A cell changed meanwhile. Nothing was renamed; try again.', true)
          }
          const next = now.map((c) => (bySource.has(c.id) ? { ...c, source: bySource.get(c.id)!, metadata: { ...c.metadata, tundra: { ...c.metadata.tundra, lastEditedBy: 'mcp:tundra_rename' } } } : c))
          if (preview) return text({ preview: true, cells: r.cells.map((c) => ({ cell: numberOf(c.id, sess), places: c.count, diff: shortDiff(now.find((x) => x.id === c.id)!.source, c.source) })), notes: r.notes })
          return text({ ...commitBatch(sess, next, 'tundra_rename'), notes: r.notes, kernel: `The kernel still holds ${from}. Run the changed cells in order.` })
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    server.tool(
      'tundra_undo_change',
      'Take back a change made by tundra_edit_cells or tundra_rename as one. Refuses if a person or agent has changed those cells since.',
      { changeId: z.string().max(16).optional().describe('Defaults to the last one') },
      async ({ changeId }) => {
        this.recordToolCall('tundra_undo_change')
        const sess = active()
        try {
          const { cells, touched } = this.batches.undo(sess.sessionId, sess.store.getDocument().id, changeId, sess.store.getDocument().cells)
          sess.store.replaceCells(cells.map((c) => (touched.includes(c.id) ? { ...c, metadata: { ...c.metadata, tundra: { ...c.metadata.tundra, lastEditedBy: 'mcp:tundra_undo_change' } } } : c)))
          return text({ undone: true, cells: touched.map((id) => `cell ${numberOf(id)}`) })
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    server.tool(
      'tundra_search',
      'Find text in every cell, code and text. Returns the cell, line and version of each match.',
      { query: z.string().min(1).max(500), matchCase: z.boolean().default(true), kind: z.enum(['code', 'markdown']).optional() },
      async ({ query, matchCase, kind }) => {
        this.recordToolCall('tundra_search')
        const { cells } = active().store.getDocument()
        const hits = searchCells(cells, query, matchCase, kind)
        // Each hit with what an edit needs (its version) and whether its cell can be believed
        const snapshot = this.discipline(active().sessionId)
        const found = doubts(cells, snapshot)
        const byId = new Map(cells.map((c) => [c.id, c]))
        return text({
          matches: hits.length,
          limited: hits.length >= 200,
          hits: hits.map(({ kind: k, ...h }) => {
            const c = byId.get(h.cellId)!
            const d = found.get(h.cellId)
            return { ...h, kind: k === 'markdown' ? 'text' : k, version: versionOf(c), ...(k === 'code' ? { state: snapshot?.states[h.cellId]?.state ?? 'not_run' } : {}), ...(d ? { doubt: `${d.word}. ${d.say}` } : {}) }
          })
        })
      }
    )

    const versionsOf = (cellId: string) => this.history?.versions(active().store.getDocument().id, cellId) ?? []
    /** 0 is now, 1 is the version before it, and so on; or an id from tundra_cell_history. */
    const versionAt = (cell: NotebookCell, at: string | number): { label: string; code: string } | null => {
      if (at === 0 || at === 'now') return { label: 'now', code: cell.source }
      const list = versionsOf(cell.id).filter((v, i) => !(i === 0 && v.code === cell.source))
      const v = at === 'last_good' ? list.find((x) => x.status === 'ok') : typeof at === 'number' ? list[at - 1] : versionsOf(cell.id).find((x) => x.id === at)
      return v ? { label: v.id, code: v.code } : null
    }
    const At = z.union([z.number().int().min(0).max(1000), z.string().max(80)])

    server.tool(
      'tundra_cell_history',
      'Walk back through a cell: each earlier version, newest first, with when it ran, whether it worked, who wrote it, its diff against the version after it and, if asked, what it printed. Without a cell, lists deleted cells that can be recovered.',
      { ...RefShape, from: z.number().int().min(1).max(1000).default(1).describe('1 is the version before now'), count: z.number().int().min(1).max(20).default(5), outputs: z.boolean().default(false) },
      async ({ cellId, index, from, count, outputs }) => {
        this.recordToolCall('tundra_cell_history')
        if (!this.history) return text('History is not available.', true)
        const doc = active().store.getDocument()
        if (cellId === undefined && index === undefined) {
          return text({ deleted: this.history.deleted(doc).map((d) => ({ cellId: d.cellId, kind: d.cellType === 'markdown' ? 'text' : d.cellType, at: d.at, code: d.code.slice(0, 1200) })) })
        }
        const cell = resolveCell(cellId, index)
        if (!cell) return text('Cell not found.', true)
        const list = versionsOf(cell.id).filter((v, i) => !(i === 0 && v.code === cell.source))
        const page = list.slice(from - 1, from - 1 + count)
        return text({
          cell: numberOf(cell.id),
          total: list.length,
          versions: page.map((v, i) => ({
            step: from + i,
            id: v.id,
            at: v.at,
            what: v.kind === 'run' ? `${v.status}${v.runs > 1 ? `, ${v.runs} runs` : ''}` : `kept: ${v.reason}`,
            by: v.author,
            diffToNext: shortDiff(v.code, from + i === 1 ? cell.source : list[from + i - 2].code),
            ...(outputs && v.kind === 'run' ? { output: formatOutputsForMcp(this.history!.outputsOf(doc.id, cell.id, v.id) ?? []).slice(0, 1500) } : {})
          })),
          ...(from - 1 + count < list.length ? { next: `from: ${from + count}` } : {})
        })
      }
    )

    server.tool(
      'tundra_compare_versions',
      'Compare two versions of a cell. A version is 0 or "now", a step number from tundra_cell_history, "last_good", or a version id.',
      { ...RefShape, before: At, after: At.default(0) },
      async ({ cellId, index, before, after }) => {
        this.recordToolCall('tundra_compare_versions')
        const cell = resolveCell(cellId, index)
        if (!cell) return text('Cell not found.', true)
        const a = versionAt(cell, before)
        const b = versionAt(cell, after)
        if (!a || !b) return text('That version is not kept.', true)
        return text({ cell: numberOf(cell.id), before: a.label, after: b.label, diff: shortDiff(a.code, b.code), source: a.code.slice(0, 6000) })
      }
    )

    server.tool(
      'tundra_restore_version',
      'Put an earlier version of a cell back, or recover a deleted cell by its id. The code it replaces is kept.',
      { ...RefShape, version: At.optional().describe('A step, "last_good" or a version id. Leave out to recover a deleted cell.'), current: z.string().max(64).optional().describe('The version from your last read of the cell. Refused if it is different now.') },
      async ({ cellId, index, version, current }) => {
        this.recordToolCall('tundra_restore_version')
        const sess = active()
        if (!this.history) return text('History is not available.', true)
        try {
          const cell = resolveCell(cellId, index)
          if (!cell) {
            if (!cellId || version !== undefined) return text('Cell not found.', true)
            this.history.recover(sess, cellId)
            return text({ recovered: true, cell: numberOf(cellId) })
          }
          if (version === undefined) return text('That cell is in the notebook. Say which version to restore.', true)
          if (current !== undefined && current !== versionOf(cell)) return text(`Cell ${numberOf(cell.id)} changed since you read it. Read it again.`, true)
          const to = versionAt(cell, version)
          if (!to) return text('That version is not kept.', true)
          const before = cell.source
          this.history.put(sess, cell.id, to.code)
          return text({ restored: to.label, cell: numberOf(cell.id), diff: shortDiff(before, to.code) })
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    const answer = (reports: RunReport[], images: ImageContent[]) => {
      const bad = reports.some((r) => r.status === 'error' || r.status === 'skipped' || r.status === 'stopped')
      return {
        ...(bad ? { isError: true as const } : {}),
        content: [{ type: 'text' as const, text: JSON.stringify(reports.length === 1 ? reports[0] : { status: reports.find((r) => r.status !== 'ok')?.status ?? 'ok', ran: reports.length, cells: reports }, null, 2) }, ...images]
      }
    }
    const progress = (extra: unknown) => {
      const e = extra as { _meta?: { progressToken?: string | number }; sendNotification?: (n: unknown) => Promise<void> } | undefined
      const token = e?._meta?.progressToken
      // Keeps a client that counts silence as failure waiting
      return token === undefined ? undefined : (ms: number): void => void e?.sendNotification?.({ method: 'notifications/progress', params: { progressToken: token, progress: Math.round(ms / 1000), message: `running, ${Math.round(ms / 1000)} s` } })?.catch?.(() => {})
    }
    const Wait = z.number().min(0).max(600).default(45).describe('Seconds to wait before answering still_running. The cell keeps running either way.')
    const author = (): string => `mcp:${server.server.getClientVersion()?.name ?? 'unknown'}`

    server.tool(
      'tundra_run_cell',
      'Run a code cell and get everything back in one answer: status (ok, error, stopped, still_running, queued, needs_input), output, plots as images, files it wrote, the error with its line, warnings about stale inputs, and cells that are now out of date. No second call is needed unless it is still running.',
      { ...RefShape, version: z.string().max(64).optional().describe('Run only if the cell still has the version you read'), withNeeded: z.boolean().default(false).describe('First run whatever it needs that is out of date, in order'), wait: Wait },
      async ({ cellId, index, version, withNeeded, wait }, extra) => {
        this.recordToolCall('tundra_run_cell')
        const sess = active()
        const cell = resolveCell(cellId, index)
        if (!cell) return text('Cell not found.', true)
        if (cell.cell_type !== 'code') return text('This is a text cell, so there is nothing to run. If it holds code, change its kind with tundra_set_cell_type first.', true)
        if (!cell.source.trim()) return text('This cell is empty.', true)
        if (version !== undefined && version !== versionOf(cell)) return text('The cell changed since you read it. Read it again before running it.', true)
        const snapshot = await this.settled(sess.sessionId)
        const order = sess.store.getDocument().cells.map((c) => c.id)
        const ids = withNeeded && snapshot?.sequence ? planFor(snapshot.sequence, order, snapshot.states, cell.id) : [cell.id]
        // It may have changed while its neighbours were being read
        const same = (): boolean => {
          const now = sess.store.getCell(cell.id)
          return now !== undefined && (version === undefined || version === versionOf(now))
        }
        return runThese(sess, ids, wait, extra, same)
      }
    )

    const runThese = async (sess: NotebookSession, ids: string[], wait: number, extra: unknown, still?: () => boolean) => {
      const batch = randomUUID()
      const who = author()
      let until = Date.now() + wait * 1000
      if (!(await this.runs.start(sess, ids, who, batch, still))) return text('The cell changed since you read it. Read it again before running it.', true)
      const reports: RunReport[] = []
      const images: ImageContent[] = []
      for (const id of ids) {
        const r = await this.runs.report(sess, id, Math.max(0, until - Date.now()), progress(extra))
        // A long list would bury the one that matters
        if (ids.length > 8 && r.report.status === 'ok' && (r.report.output?.length ?? 0) > 400) r.report.output = `${r.report.output!.slice(0, 400)}… (tundra_read_output for the rest)`
        // What comes after it cannot start, so there is nothing to wait for
        if (r.report.status === 'needs_input') until = 0
        reports.push(r.report)
        images.push(...r.images)
      }
      return answer(reports, images.slice(-5))
    }

    server.tool(
      'tundra_run_cells',
      'Run several cells in order and get one answer for each, as tundra_run_cell does. Stops at the first failure; later ones are reported as skipped. which: given cells, all code cells, those out of date (stale, or with old input), or those that have not run.',
      { which: z.enum(['cells', 'all', 'out_of_date', 'not_run']).default('cells'), cells: z.array(z.object(RefShape)).max(500).default([]), wait: Wait },
      async ({ which, cells, wait }, extra) => {
        this.recordToolCall('tundra_run_cells')
        const sess = active()
        // Before anything waits: the person may turn to another notebook meanwhile
        const found = cells.map((c) => resolveCell(c.cellId, c.index, sess))
        const code = sess.store.getDocument().cells.filter((c) => c.cell_type === 'code' && c.source.trim())
        const snapshot = await this.settled(sess.sessionId)
        const sequence = snapshot?.sequence ?? EMPTY
        const old = oldInputs(sequence, sequence.order ?? [], snapshot?.states ?? {})
        const state = (id: string) => snapshot?.states[id]?.state ?? 'not_run'
        let ids: string[]
        if (which === 'cells') {
          if (found.some((c) => !c)) return text('One of those cells was not found. Nothing was run.', true)
          ids = [...new Set(found.filter((c) => c!.cell_type === 'code' && c!.source.trim()).map((c) => c!.id))]
        } else ids = code.filter((c) => which === 'all' || (which === 'out_of_date' ? state(c.id) === 'stale' || state(c.id) === 'error' || old.has(c.id) : state(c.id) === 'not_run')).map((c) => c.id)
        if (!ids.length) return text(which === 'out_of_date' ? 'Everything that has run is up to date.' : 'There is nothing to run.')
        return runThese(sess, ids, wait, extra)
      }
    )

    server.tool(
      'tundra_wait',
      'Keep waiting for a cell that tundra_run_cell reported as still_running, queued or needs_input. Answers as tundra_run_cell does.',
      { ...RefShape, wait: Wait },
      async ({ cellId, index, wait }, extra) => {
        this.recordToolCall('tundra_wait')
        const cell = resolveCell(cellId, index)
        if (!cell) return text('Cell not found.', true)
        // Waiting on a cell that asks the person something waits for their answer
        const r = await this.runs.report(active(), cell.id, wait * 1000, progress(extra), true)
        return answer([r.report], r.images)
      }
    )

    server.tool('tundra_interrupt', 'Stop the cell that is running now. Variables are kept. Queued cells are not run.', {}, async () => {
      this.recordToolCall('tundra_interrupt')
      try {
        const sess = active()
        // As described: queued cells do not run, whoever queued them
        const dropped = this.coordinator.dropQueue(sess.sessionId)
        await this.coordinator.interruptKernel(sess.sessionId)
        return text(`Asked the kernel to stop.${dropped ? ` ${dropped} queued ${dropped === 1 ? 'cell was' : 'cells were'} taken off the queue.` : ''} Use tundra_wait on the cell to see how it ended.`)
      } catch (err) {
        return text(message(err), true)
      }
    })

    server.tool(
      'tundra_read_output',
      "Read a cell's output without running it: the whole text in pages, its plots as images, and its other files. Says whether the output still belongs to the code.",
      { ...RefShape, offset: z.number().int().min(0).default(0), limit: z.number().int().min(100).max(50_000).default(8000), search: z.string().max(200).optional().describe('Only lines that contain this') },
      async ({ cellId, index, offset, limit, search }) => {
        this.recordToolCall('tundra_read_output')
        const cell = resolveCell(cellId, index)
        if (!cell) return text('Cell not found.', true)
        if (cell.cell_type !== 'code') return text('Text cells have no output.', true)
        const all = plainOutput(cell.outputs)
        const body = search ? all.split('\n').map((l, i) => `${i + 1}: ${l}`).filter((l) => l.includes(search)).join('\n') : all
        const sess = active()
        const snapshot = await this.settled(sess.sessionId)
        const state = snapshot?.states[cell.id]?.state ?? 'not_run'
        const doubt = doubtField(sess.store.getDocument().cells, snapshot, cell.id)
        const errorStands = state === 'error' && !snapshot?.states[cell.id]?.edited && !doubt.doubt?.startsWith('OLD INPUT')
        const number = numberOf(cell.id)
        const read = offset === 0 && !search ? await readOutputs(cell.outputs, cell.source, this.media) : null
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify({ cell: number, state, trustworthy: errorStands || (state === 'fresh' && !doubt.doubt), ...doubt, characters: body.length, from: offset, text: body.slice(offset, offset + limit) || '(no text)', ...(offset + limit < body.length ? { next: `offset: ${offset + limit}` } : {}), ...(read?.error ? { error: read.error } : {}), ...(read?.files.length ? { files: read.files } : {}) }, null, 2) },
            ...(read?.images ?? [])
          ]
        }
      }
    )

    /** Pages of a drawing, as images small enough to send and as files. */
    const attach = async (shot: Shot, name: (id: string) => string) => {
      const pictures: ImageContent[] = []
      const pages: Array<{ shows: string[]; file?: string; attached: boolean }> = []
      for (const p of shot.pages) {
        const file = await keep(p.png, 'image/png').catch(() => null)
        const small = this.media.shrink?.(p.png, 'image/png') ?? { data: p.png, mime: 'image/png' }
        const attached = small.data.length <= 1_500_000
        if (attached) pictures.push({ type: 'image', data: small.data.toString('base64'), mimeType: small.mime })
        pages.push({ shows: p.ids.map(name), ...(file ? { file: file.path } : {}), attached })
      }
      return { pictures, pages }
    }

    const shoot = async (sess: NotebookSession, pick: (cells: NotebookCell[]) => string[] | string, part: ShotRequest['part'], maxPages: number, theme?: 'light' | 'dark') => {
      if (!this.shooter) return text('Pictures are not available here.', true)
      // One moment of the notebook, whatever changes while it is drawn
      const snapshot = await this.settled(sess.sessionId)
      const doc = sess.store.getDocument()
      const ids = pick(doc.cells)
      if (typeof ids === 'string') return text(ids, true)
      const name = (id: string): string => `cell ${doc.cells.findIndex((c) => c.id === id) + 1}`
      try {
        const shot = await this.shooter({ doc, snapshot, ids, part, maxPages, theme })
        const { pictures, pages } = await attach(shot, name)
        const notes = [
          ...(shot.cut ? [`${name(shot.cut)} is taller than the picture, so its end is missing. Use tundra_read_output for the rest.`] : []),
          ...(shot.scripted.length ? [`Scripts never run for a picture, so interactive output is missing from ${shot.scripted.map(name).join(', ')}.`] : []),
          ...(shot.late ? ['Some pictures or frames had not finished loading.'] : [])
        ]
        const body = { pictures: pages, ...(notes.length ? { notes } : {}), ...(shot.next ? { next: `fromIndex: ${doc.cells.findIndex((c) => c.id === shot.next)}` } : {}) }
        return { content: [{ type: 'text' as const, text: JSON.stringify(body, null, 2) }, ...pictures] }
      } catch (err) {
        return text(message(err), true)
      }
    }
    const ThemeArg = z.enum(['light', 'dark']).optional().describe('As the person sees it when left out')

    server.tool(
      'tundra_screenshot_cell',
      'A picture of one cell as the person sees it, with its number, state and plots. part: both, only the input (code or text), or only the output. Off-screen cells work too, and the view does not move. Also saved as a PNG.',
      { ...RefShape, part: z.enum(['both', 'input', 'output']).default('both'), theme: ThemeArg },
      async ({ cellId, index, part, theme }) => {
        this.recordToolCall('tundra_screenshot_cell')
        const sess = active()
        const cell = resolveCell(cellId, index, sess)
        if (!cell) return text('Cell not found.', true)
        if (part === 'output' && cell.cell_type !== 'code') return text('Text cells have no output. Use part input.', true)
        return shoot(sess, (cells) => {
          const now = cells.find((c) => c.id === cell.id)
          if (!now) return 'Cell not found.'
          if (part === 'output' && !now.outputs.length) return 'This cell has no output. Run it first.'
          return [now.id]
        }, part, 4, theme)
      }
    )

    server.tool(
      'tundra_screenshot_notebook',
      'Pictures of the notebook as the person sees it, from the given cell down. Pages break between cells. The answer says which cells each picture shows and the index to go on from. Also saved as PNGs.',
      { fromIndex: z.number().int().min(0).default(0).describe('The cell to start from'), pages: z.number().int().min(1).max(5).default(3), theme: ThemeArg },
      async ({ fromIndex, pages, theme }) => {
        this.recordToolCall('tundra_screenshot_notebook')
        const sess = active()
        return shoot(sess, (cells) => {
          const ids = cells.slice(fromIndex).map((c) => c.id)
          return ids.length ? ids : fromIndex ? 'There is no cell at that index.' : 'This notebook has no cells.'
        }, 'both', pages, theme)
      }
    )

    /** The notebook as bands and links, at one moment, and the cell asked about. */
    const flowNow = async (sess: NotebookSession, cellId?: string, index?: number) => {
      const snapshot = await this.settled(sess.sessionId)
      const doc = sess.store.getDocument()
      const asked = cellId !== undefined || index !== undefined
      const cell = cellId !== undefined ? doc.cells.find((c) => c.id === cellId) : index !== undefined ? doc.cells[index] : undefined
      if (asked && !cell) throw new Error('Cell not found.')
      if (cell && (cell.cell_type !== 'code' || !cell.source.trim())) throw new Error(`Cell ${doc.cells.indexOf(cell) + 1} is ${cell.cell_type === 'code' ? 'empty' : 'a text cell'}, so nothing flows through it.`)
      const flow = buildFlow(doc.cells.map((c) => ({ id: c.id, type: c.cell_type, source: c.source })), snapshot?.sequence ?? EMPTY)
      if (!flow.bands.length) throw new Error('This notebook has no code to draw.')
      // As the rings say it: fresh code on input that is out of date is not fresh
      const states: Record<string, { state: CellState | 'old input' | (string & {}) }> = { ...snapshot?.states }
      for (const id of oldInputs(snapshot?.sequence ?? EMPTY, snapshot?.sequence?.order ?? [], snapshot?.states ?? {}).keys()) states[id] = { state: 'old input' }
      // The other doubts the screen shows on a fresh cell, by their own word
      for (const [id, d] of doubts(doc.cells, snapshot)) if (states[id]?.state === 'fresh') states[id] = { state: d.word.toLowerCase() }
      return { snapshot, doc, flow, cell, states }
    }

    server.tool(
      'tundra_read_flow',
      'What flows where in the notebook, exactly, in words: cells under each heading, what each one does, its state, what it takes, makes and feeds. With a cell, only what it needs and feeds. mermaid gives the same as a diagram. Links that only carry imports are left out. Prefer this to the picture.',
      { ...RefShape, format: z.enum(['outline', 'mermaid']).default('outline') },
      async ({ cellId, index, format }) => {
        this.recordToolCall('tundra_read_flow')
        try {
          const { states, flow, cell } = await flowNow(active(), cellId, index)
          const only = cell ? around(flow, cell.id) : new Set<string>()
          const out = format === 'mermaid' ? flowMermaid(flow, states, only) : flowOutline(flow, states, only)
          return text(out.length > MAX_PYTHON ? `${out.slice(0, MAX_PYTHON)}\n… shortened. Ask about one cell.` : out)
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    server.tool(
      'tundra_screenshot_flow',
      'A picture of what flows where, as the Flow panel draws it: a band for each heading, colors for what cells do, rings for their state, amber for old values. With a cell, what it needs and feeds stands out. open: all shows every cell, folded only the bands, auto folds large notebooks. Also saved as PNGs.',
      { ...RefShape, open: z.enum(['auto', 'all', 'folded']).default('auto'), width: z.number().int().min(380).max(1600).default(900), theme: ThemeArg },
      async ({ cellId, index, open, width, theme }) => {
        this.recordToolCall('tundra_screenshot_flow')
        if (!this.shooter) return text('Pictures are not available here.', true)
        try {
          const { snapshot, doc, flow, cell } = await flowNow(active(), cellId, index)
          const shot = await this.shooter({ doc, snapshot, ids: [], part: 'both', maxPages: 6, theme, flow: { open, width, focus: cell?.id ?? null } })
          const { pictures, pages } = await attach(shot, (title) => title)
          const notes = [
            ...(shot.next || shot.cut ? ['Not everything fitted. Use a larger width, open: folded, or a cell.'] : []),
            ...(shot.late ? ['It had not finished drawing.'] : []),
            ...(flow.importLinks ? [`${flow.importLinks} links that only carry imports are not drawn.`] : [])
          ]
          return { content: [{ type: 'text' as const, text: JSON.stringify({ pictures: pages, ...(notes.length ? { notes } : {}) }, null, 2) }, ...pictures] }
        } catch (err) {
          return text(message(err), true)
        }
      }
    )

    server.tool(
      'tundra_inspect_variables',
      'What the kernel holds now: name, type, shape and preview, with RAM and GPU memory. Give up to 20 names for the details of each: device, dtype, size, range, NaN and infinite counts, gradients and bad weights of models, columns with missing values and quartiles of tables.',
      { names: z.array(z.string().max(200)).max(100).optional(), limit: z.number().int().min(1).max(500).default(60) },
      async ({ names, limit }) => {
        this.recordToolCall('tundra_inspect_variables')
        const sess = active()
        if (sess.kernelStatus === 'busy') return text('A cell is running, so the kernel cannot answer now. Try again when it ends.', true)
        // An empty list from a kernel that is not there would read as "nothing defined"
        if (sess.kernelStatus !== 'idle') return text(`The kernel is ${sess.kernelStatus === 'disconnected' ? 'not started' : sess.kernelStatus}, so it cannot say what it holds. Run a cell to start it.`, true)
        const all = await this.coordinator.inspectVariables(sess.sessionId)
        const wanted = names ? all.filter((v) => names.includes(v.name)) : all
        const sid = sess.sessionId
        // Where the kernel cannot say more, what it did say still stands
        const [memory, details] = await Promise.all([
          this.coordinator.kernelMemory?.(sid).catch(() => null),
          names?.length ? this.coordinator.variableDetails?.(sid, names.slice(0, 20)).catch(() => null) : null
        ])
        // Who made each value, as the kernel reported it
        const kernel = (await this.settled(sid))?.kernel
        const order = sess.store.getDocument().cells.map((c) => c.id)
        const made = (name: string): Record<string, unknown> => {
          if (!kernel?.watching || !Object.hasOwn(kernel.held, name)) return {}
          const at = order.indexOf(kernel.held[name].cell)
          const ghost = kernel.ghosts.find((g) => g.name === name)
          return { madeBy: at >= 0 ? `cell ${at + 1}` : 'a deleted cell', ...(ghost ? { ghost: ghost.why === 'deleted' ? 'its cell was deleted' : 'that cell no longer makes it' } : {}) }
        }
        const vars = { ...(memory ? { memory: { ...(memory.ram !== null ? { ram: bytes(memory.ram) } : {}), gpus: memory.devices.map((d) => ({ name: d.name, free: bytes(d.free), total: bytes(d.total), inUse: bytes(d.allocated), cached: bytes(Math.max(0, d.reserved - d.allocated)) })) } } : {}), ...(details ? { details } : {}), total: wanted.length, shown: Math.min(limit, wanted.length), variables: wanted.slice(0, limit).map((v) => ({ ...v, ...made(v.name) })), ...(names ? { notFound: names.filter((n) => !all.some((v) => v.name === n)) } : {}) }
        return {
          content: [{ type: 'text', text: JSON.stringify(vars, null, 2) }]
        }
      }
    )

    server.tool(
      'tundra_list_packages',
      'List the Python packages installed where the notebook\'s kernel runs: its uv environment here, or the kernel\'s own Python on another machine.',
      {},
      async () => {
        this.recordToolCall('tundra_list_packages')
        const at = active()
        if (at.remote) {
          const map = await this.coordinator.remotePackages(at.sessionId, [])
          return text(JSON.stringify(map.packages.map((p) => ({ name: p.name, version: p.version })), null, 2))
        }
        const pythonPath =
          active().pythonPath || this.uvManager.getDefaultKernelPythonPath()
        const pkgs = await this.uvManager.listInstalledPackages(pythonPath)
        return {
          content: [{ type: 'text', text: JSON.stringify(pkgs, null, 2) }]
        }
      }
    )

    server.tool(
      'tundra_install_packages',
      'Install Python packages where the notebook\'s kernel runs: with uv here, or with pip in the kernel\'s own Python on another machine.',
      {
        packages: PackageListSchema
      },
      async ({ packages }) => {
        this.recordToolCall('tundra_install_packages')
        const sess = active()
        const { id } = sess.store.getDocument()
        const result = sess.remote
          ? await this.coordinator.remotePip(sess.sessionId, 'install', packages)
          : await this.uvManager.installPackages(sess.pythonPath || this.uvManager.getDefaultKernelPythonPath(), packages)
        // Installing takes a while, and another notebook may be there by now
        if (result.ok && !sess.store.disposed && sess.store.getDocument().id === id) {
          sess.store.recordInstalledPackages(packages)
        }
        return {
          isError: !result.ok,
          content: [{ type: 'text', text: result.output || (result.ok ? 'Installed.' : 'Failed.') }]
        }
      }
    )

    server.tool(
      'tundra_create_notebook_env',
      'Create an isolated per-notebook uv Python environment, install ipykernel, and switch the kernel to it.',
      {
        pythonVersion: PythonVersionSchema.default('3.12')
      },
      async ({ pythonVersion }) => {
        this.recordToolCall('tundra_create_notebook_env')
        const sess = active()
        if (sess.remote) return text(`This notebook runs on ${sess.remote}. The person chooses where it runs, in the kernel menu.`, true)
        const { id } = sess.store.getDocument()
        const env = await this.uvManager.createNotebookEnv(id, pythonVersion)
        const envDir = this.uvManager.getNotebookEnvDir(id)
        // Making it takes a while, and the notebook goes on
        const doc = sess.store.getDocument()
        if (sess.store.disposed || doc.id !== id) return text('The notebook was closed meanwhile. Its environment was made, but nothing uses it yet.', true)
        const current = doc.metadata.tundra
        sess.store.updateTundraMetadata(
          {
            environment: {
              gpuMode: 'auto',
              packages: [],
              ...current?.environment,
              pythonPath: env.pythonPath,
              envKind: env.kind,
              pythonVersion: env.version,
              managedEnvDir: envDir
            }
          },
          true
        )
        const cwd = doc.filePath ? dirname(doc.filePath) : process.cwd()
        await this.coordinator.startKernel(
          sess.sessionId,
          env.pythonPath,
          cwd,
          current?.environment.gpuMode ?? 'auto'
        )
        return {
          content: [{ type: 'text', text: JSON.stringify(env, null, 2) }]
        }
      }
    )

    server.tool(
      'tundra_detect_gpu',
      'Detect available GPU hardware (NVIDIA CUDA, AMD ROCm, Apple MPS) on the host machine.',
      {},
      async () => {
        this.recordToolCall('tundra_detect_gpu')
        const gpu = await this.uvManager.detectGpuHardware()
        return {
          content: [{ type: 'text', text: JSON.stringify(gpu, null, 2) }]
        }
      }
    )

    server.tool(
      'tundra_save_notebook',
      'Save the current Tundra Notebook (.ipynb) to disk if it has a file path.',
      {},
      async () => {
        this.recordToolCall('tundra_save_notebook')
        const store = active().store
        const doc = store.getDocument()
        if (!doc.filePath) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Notebook has not been saved to a file path yet.' }]
          }
        }
        await store.saveFile(doc.filePath)
        return {
          content: [{ type: 'text', text: `Saved ${doc.filePath}` }]
        }
      }
    )

    return server
  }

  /** Shorter in tests. */
  heartbeatMs = 15_000

  private async readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of req) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if ((total += part.length) > MAX_BODY) return TOO_LARGE
      chunks.push(part)
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim()
    return raw ? JSON.parse(raw) : undefined
  }

  async start(): Promise<McpServerStatus> {
    if (this.httpServer) return this.status

    this.httpServer = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
      let url: URL
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        res.writeHead(400).end('Bad Request')
        return
      }
      if (url.pathname !== '/mcp') {
        res.writeHead(404).end('Not Found')
        return
      }

      // A web page must never reach the notebook, not even under a name that points here
      const host = (req.headers.host ?? '').replace(/:\d+$/, '')
      if (req.headers.origin !== undefined || !['127.0.0.1', 'localhost'].includes(host)) {
        res.writeHead(403).end('Forbidden')
        return
      }

      const key = url.searchParams.get('key')
      const mode = key === this.keys.edit ? 'edit' : key === this.keys.read ? 'read' : null
      const sessionId = req.headers['mcp-session-id'] as string | undefined
      // A session keeps the rights it began with
      if (mode === null || (sessionId && this.modes.has(sessionId) && this.modes.get(sessionId) !== mode)) {
        res.writeHead(403).end('Forbidden')
        return
      }

      // Clients give up on a silent answer after a few minutes, and a cell may take longer
      // Only streams stay open after their headers; every other answer is sent whole
      const beat = setInterval(() => {
        if (res.headersSent && !res.writableEnded && res.statusCode === 200) res.write(': working\n\n')
      }, this.heartbeatMs)
      res.once('close', () => clearInterval(beat))

      try {
        if (req.method === 'POST') {
          const body = await this.readJsonBody(req)
          if (body === TOO_LARGE) {
            res.writeHead(413, { Connection: 'close' }).end('Too large')
            return
          }
          let transport = sessionId ? this.transports.get(sessionId) : undefined

          if (!transport) {
            transport = new StreamableHTTPServerTransport({
              sessionIdGenerator: () => randomUUID(),
              onsessioninitialized: (sid) => {
                this.transports.set(sid, transport!)
                this.modes.set(sid, mode)
                this.emitStatus()
              }
            })
            transport.onclose = () => {
              if (transport?.sessionId) {
                this.transports.delete(transport.sessionId)
                this.modes.delete(transport.sessionId)
                this.emitStatus()
              }
            }
            const mcpServer = this.createMcpInstance(mode === 'read')
            await mcpServer.connect(transport)
          }

          await transport.handleRequest(req, res, body)
          return
        }

        if (req.method === 'GET' || req.method === 'DELETE') {
          const transport = sessionId ? this.transports.get(sessionId) : undefined
          if (!transport) {
            res.writeHead(400).end('Invalid or missing mcp-session-id')
            return
          }
          await transport.handleRequest(req, res)
          return
        }

        res.writeHead(405).end('Method Not Allowed')
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500).end(err instanceof Error ? err.message : 'MCP Server Error')
        }
      }
    })

    await new Promise<void>((resolve) => {
      this.httpServer!.listen(0, '127.0.0.1', () => resolve())
    })

    const addr = this.httpServer.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    this.base = `http://127.0.0.1:${port}/mcp`
    const url = this.urlFor('edit')

    this.emitStatus({
      running: true,
      port,
      url
    })

    return this.status
  }

  async stop(): Promise<void> {
    for (const transport of this.transports.values()) {
      try {
        await transport.close()
      } catch {
        // ignore
      }
    }
    this.transports.clear()
    if (this.httpServer) {
      this.httpServer.close()
      this.httpServer = null
    }
    this.base = null
    this.emitStatus({ running: false, url: null, port: null })
  }
}
