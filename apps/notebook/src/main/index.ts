import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron'
import { existsSync, promises as fs } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join } from 'path'
import type { TundraEvent } from '@shared/contracts/events'
import { worstState, type CellState, type DisciplineSnapshot } from '@shared/discipline'
import { diffDocument } from '@shared/doc-patch'
import type { ExportResult } from '@shared/history'
import type { InputRequestEvent, NotebookDocument, TundraNotebookMetadata } from '@shared/types'
import {
  AgentIdSchema,
  AgentSendSchema,
  ChatIdSchema,
  ChatSaveSchema,
  ChatTitleSchema,
  CellVersionArgsSchema,
  CliIdSchema,
  VariableNamesSchema,
  AsideMessageSchema,
  BranchNameSchema,
  BringBackSchema,
  MergeArgsSchema,
  MergeFinishSchema,
  CommitHashSchema,
  CommitMessageSchema,
  ExportFormatSchema,
  ExportHtmlSchema,
  RunIdSchema,
  CellIdListSchema,
  CellIdSchema,
  CompleteCodeArgsSchema,
  CreateNotebookEnvArgsSchema,
  FilePathSchema,
  FingerprintSchema,
  InputReplyArgsSchema,
  InsertCellArgsSchema,
  InstallPackagesArgsSchema,
  KernelIdSchema,
  LaunchCliSchema,
  MoveCellArgsSchema,
  PreferenceKeySchema,
  PipActionSchema,
  PreferenceValueSchema,
  PackageListSchema,
  PtyResizeArgsSchema,
  RemotePathSchema,
  SessionIdSchema,
  ServerAddressSchema,
  StartKernelArgsSchema,
  SyncRequirementsArgsSchema,
  UpdateCellArgsSchema,
  UpdateCellTypeArgsSchema,
  UpdateTundraMetadataPatchSchema,
  VaultCreateArgsSchema,
  VaultRenameArgsSchema,
  parseOrThrow
} from '@shared/schemas/ipc'
import { isSafeExternalUrl } from './externalUrl'
import { cliPath, connectCli, connectCommand, discoverInstalledClis } from './cliDiscovery'
import { TundraMcpServer } from './mcpServer'
import { PtyManager } from './ptyManager'
import { AgentChat } from './services/agent-chat'
import { forgetSessions, sessionsOf } from './services/agent-sessions'
import { listModels } from './services/agent-models'
import { CellHistory } from './services/cell-history'
import { CodeAnalyzer } from './services/code-analyzer'
import { DisciplineService } from './services/discipline-service'
import { drawSvg, shrinkImage, toMarkdown, toPdf } from './services/document-export'
import { EventDispatcher } from './services/event-dispatcher'
import { buildScript, freePath, packageMap, renameInCells, writeScript } from './services/export-service'
import { doubtNotes, doubts, freshWord, savedNote } from '@shared/export-marks'
import { oldInputs } from '@shared/sequence'
import { rebaseEdit } from '@shared/rebase-edit'
import { GitDesk } from './services/git-desk'
import { GitBranches } from './services/git-branches'
import { GitRemote } from './services/git-remote'
import { OutsideWatch } from './services/outside-watch'
import { Arctic } from './services/arctic'
import { cleanNotebook, GitService } from './services/git-service'
import { isCopy, PyCopy } from './services/py-copy'
import { ExecutionCoordinator } from './services/execution-coordinator'
import { forgetOutputs } from './services/output-reader'
import { parseServer, type RemoteServer } from '@shared/remote'
import { shootNotebook } from './services/notebook-shot'
import { latest } from './services/latest'
import { PersistenceService } from './services/persistence-service'
import { PythonBridgeClient } from './services/python-bridge-client'
import { VaultService } from './services/vault-service'
import { RunLedger } from './services/run-ledger'
import { SessionManager, type NotebookSession } from './services/session-manager'
import { UvManager } from './uvManager'

let mainWindow: BrowserWindow | null = null

const persistence = new PersistenceService()
const dispatcher = new EventDispatcher()
const sessions = new SessionManager({ persistence, autosaveDelayMs: 2500 })
const uvManager = new UvManager()
const bridgeClient = new PythonBridgeClient({
  getBridgePythonPath: () => uvManager.getBridgePythonPath(),
  dispatcher
})
const coordinator = new ExecutionCoordinator(sessions, bridgeClient, dispatcher, uvManager)
const ledger = new RunLedger(persistence.getDatabase())
const analyzer = new CodeAnalyzer()
const discipline = new DisciplineService({ sessions, coordinator, analyzer, ledger })
const arctic = new Arctic()
const pyCopy = new PyCopy(arctic, persistence)
const git = new GitService(pyCopy)
const branches = new GitBranches(git, pyCopy)
const gitRemote = new GitRemote(git, persistence)
const vault = new VaultService({
  persistence,
  sessions,
  trash: (path) => shell.trashItem(path),
  defaultRoot: join(app.getPath('home'), 'Tundra'),
  copy: pyCopy,
  renamed: (path) => git.ignoreNotebook(path)
})
const history = new CellHistory(persistence.getDatabase(), ledger, sessions)
const desk = new GitDesk({ sessions, git, branches, remote: gitRemote, copy: pyCopy, history, vaultRoot: () => vault.root(), isBusy: (id) => Boolean(coordinator.getActiveCellId(id) || coordinator.getQueuedCount(id)) })
/** Who is waiting for the person to type something. */
const inputs = new Map<string, InputRequestEvent>()
const mcpServer = new TundraMcpServer(sessions, coordinator, uvManager, (id) => discipline.getSnapshot(id), history, (sess, from, to) =>
  renameInCells(
    sess.pythonPath ?? coordinator.getDefaultPythonPath(),
    analyzer.scriptPath(),
    sess.store.getDocument().cells.flatMap((c, i) => (c.cell_type === 'code' ? [{ id: c.id, number: i + 1, source: c.source }] : [])),
    from,
    to
  ),
  (sess, source) => analyzer.syntax(sess.pythonPath ?? coordinator.getDefaultPythonPath(), source),
  (sessionId, cellId) => {
    const r = inputs.get(sessionId)
    return r && r.cellId === cellId ? r.prompt || '(no prompt)' : null
  },
  { shrink: shrinkImage, drawSvg },
  (id) => discipline.settled(id),
  (r) => {
    const seen = persistence.getAllPreferences().theme
    return shootNotebook({ ...r, theme: r.theme ?? (seen === 'light' || seen === 'dark' ? seen : 'system') })
  },
  arctic,
  desk
)
const agentChat = new AgentChat()
/** The .nb.py follows a notebook a moment after it is saved. */
const followers = new Map<string, NodeJS.Timeout>()
async function followNow(sessionId: string): Promise<void> {
  const timer = followers.get(sessionId)
  if (!timer) return
  clearTimeout(timer)
  followers.delete(sessionId)
  const store = sessions.getSession(sessionId)?.store
  const doc = store?.getDocument()
  if (store && doc?.filePath && !doc.dirty) await pyCopy.sync(doc.filePath, store.serializeDocument()).catch(() => {})
}
/** One at a time, so what was decided last is what the file holds. */
let urlWrites: Promise<unknown> = Promise.resolve()
let agentStarting = false
let quitting = false
function writeMcpUrl(which: () => string | null | undefined): Promise<void> {
  const write = urlWrites.then(async () => {
    const url = which()
    if (url) await fs.writeFile(MCP_URL_FILE, url, { mode: 0o600 })
  })
  urlWrites = write.catch(() => {})
  return write
}
/** An agent in Ask mode may be about to read the file; it must not find the address that edits. */
function saveMcpUrl(): Promise<void> {
  return writeMcpUrl(() => (agentChat.running || agentStarting || quitting ? null : mcpServer.urlFor('edit'))).catch(() => {})
}
/** Where agents that were connected through their own settings find this run of the app. */
const MCP_URL_FILE = join(homedir(), '.tundra-notebook', 'mcp-url')

function stdioProxyPath(): string {
  const packaged = join(process.resourcesPath || '', 'mcp', 'stdio-proxy.mjs')
  return existsSync(packaged) ? packaged : join(app.getAppPath(), 'resources', 'mcp', 'stdio-proxy.mjs')
}
const ptyManager = new PtyManager()

/** Interpreters this app found, made or was told of by the person. Others are never started. */
const pythons = new Set<string>()
function trustedPython(path: string): string {
  const own = [uvManager.getDefaultKernelPythonPath(), coordinator.getDefaultPythonPath()]
  const open = sessions.listSessionIds().map((id) => sessions.getSession(id)!.pythonPath)
  if (pythons.has(path) || own.includes(path) || open.includes(path)) return path
  throw new Error('That Python is not one Tundra knows.')
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 760,
    minHeight: 520,
    title: 'Tundra',
    icon: app.isPackaged ? join(app.getAppPath(), 'logo', 'icon.png') : join(app.getAppPath(), '..', '..', 'packages', 'brand', 'logo', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#10131a' : '#e7eef5',
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // Output frames show only what Tundra put in them
  mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame || /^about:(srcdoc|blank)/.test(event.url)) return
    event.preventDefault()
  })

  const win = mainWindow
  const tellMaximized = (): void => sendToRenderer('window:maximized', win.isMaximized())
  win.on('maximize', tellMaximized)
  win.on('unmaximize', tellMaximized)

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Links inside notebook content must never replace the app itself
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url === mainWindow?.webContents.getURL()) return
    event.preventDefault()
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * Start the kernel early so the first run is quick. Only with Tundra's own
 * Python: a path stored in a file must not run just because the file was opened.
 */
function warmKernel(sess: NotebookSession): void {
  if (!uvManager.getStatus().ready || sess.kernelStatus !== 'disconnected') return
  const stored = sess.store.getDocument().metadata.tundra?.environment.pythonPath
  const own = uvManager.getDefaultKernelPythonPath()
  if (stored && stored !== own) return
  coordinator.startKernel(sess.sessionId, own).catch(() => {})
}

function registerIpc(): void {
  const active = () => sessions.getActiveSession()

  // Forward live events to renderer
  let sentDoc: NotebookDocument | null = null
  // A fast run changes the notebook thousands of times; a screen needs thirty a second
  let newest: NotebookDocument | null = null
  const documents = latest(33, () => {
    if (!newest || sentDoc === newest) return
    sendToRenderer('notebook:updated', diffDocument(sentDoc, newest))
    sentDoc = newest
  })
  sessions.on('active_document_changed', (doc: NotebookDocument) => {
    const other = newest !== null && newest.id !== doc.id
    newest = doc
    // Another notebook must never wait behind this one
    if (other) documents.flush()
    else documents.poke()
  })
  let activeChanged = false
  const snapshots = latest(80, () => {
    // Read now, not when it was asked for: the tab may have changed since
    const now = activeChanged ? discipline.getSnapshot(sessions.getActiveSessionId()) : null
    activeChanged = false
    if (now) sendToRenderer('discipline:updated', now)
    sendTabStates()
  })
  discipline.on('updated', (snapshot: DisciplineSnapshot) => {
    if (snapshot.sessionId === sessions.getActiveSessionId()) activeChanged = true
    snapshots.poke()
  })
  // One word per open notebook, so a tab can say it needs you without being opened
  const tabStates = (): Record<string, CellState> =>
    Object.fromEntries(
      sessions.listSessionIds().map((id) => {
        const snapshot = discipline.getSnapshot(id)
        const cells = sessions.getSession(id)!.store.getDocument().cells
        // Old input, or a word from the kernel, makes a fresh cell need the person, as on the page
        const seq = snapshot?.sequence
        const old = seq ? oldInputs(seq, seq.order ?? [], snapshot.states) : new Map()
        const code = cells.filter((c) => c.cell_type === 'code' && (c.source.trim() || c.outputs.length || snapshot?.kernel?.notes[c.id]?.length))
        return [id, worstState(code.map((c) => {
          const state = snapshot?.states[c.id]?.state ?? 'not_run'
          return state === 'fresh' && freshWord(snapshot, c.id, old, c.outputs.length > 0) ? 'stale' : state
        }))]
      })
    )
  let sentTabs = ''
  const sendTabStates = (): void => {
    const tabs = tabStates()
    const key = JSON.stringify(tabs)
    if (key === sentTabs) return
    sentTabs = key
    sendToRenderer('discipline:tabs', tabs)
  }
  ipcMain.handle('discipline:get-tabs', () => tabStates())
  let shownInTabs = sessions.getActiveSessionId()
  let shownSession = sessions.getActiveSessionId()
  sessions.on('sessions_changed', () => {
    const activeId = sessions.getActiveSessionId()
    if (activeId === shownSession) return
    shownSession = activeId
    sendToRenderer('discipline:updated', discipline.getSnapshot(activeId))
  })
  const summaries = latest(50, () =>
    sendToRenderer(
      'sessions:updated',
      sessions.listSummaries((sid) => coordinator.getQueuedCount(sid))
    )
  )
  sessions.on('sessions_changed', () => {
    const changedTab = sessions.getActiveSessionId() !== shownInTabs
    shownInTabs = sessions.getActiveSessionId()
    if (changedTab) summaries.flush()
    else summaries.poke()
  })
  uvManager.on('status', (status) => sendToRenderer('uv:status', status))
  mcpServer.on('status', (status) => sendToRenderer('mcp:status', status))
  ptyManager.on('data', (data) => sendToRenderer('pty:data', data))
  ptyManager.on('exit', (code) => sendToRenderer('pty:exit', code))

  // A stopped, killed or switched kernel, or a closed notebook, has no prompt waiting
  sessions.on('kernel_life_changed', (id: string) => inputs.delete(id))
  sessions.on('session_closed', (id: string) => inputs.delete(id))
  dispatcher.on('event', (event: TundraEvent) => {
    if (event.type === 'kernel_input_request') inputs.set(event.sessionId, event.request)
    // A run starting means no earlier prompt is waiting any more
    else if (event.type === 'execution_completed' || event.type === 'execution_started' || event.type === 'kernel_died' || event.type === 'kernel_restarted') inputs.delete(event.sessionId)
    sendToRenderer('tundra:event', event)
    if (event.sessionId !== sessions.getActiveSessionId()) return

    if (event.type === 'kernel_status_changed') {
      sendToRenderer('kernel:status', event.status)
    } else if (event.type === 'kernel_telemetry') {
      sendToRenderer('kernel:telemetry', event.telemetry)
    } else if (event.type === 'kernel_input_request') {
      sendToRenderer('kernel:input-request', event.request)
    }
  })

  // Window buttons
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false)
  ipcMain.on('window:action', (_e, action: unknown) => {
    if (action === 'minimize') mainWindow?.minimize()
    else if (action === 'close') mainWindow?.close()
    else if (action === 'maximize') {
      if (mainWindow?.isMaximized()) mainWindow.unmaximize()
      else mainWindow?.maximize()
    }
  })

  // Session management
  ipcMain.handle('session:list', () =>
    sessions.listSummaries((sid) => coordinator.getQueuedCount(sid))
  )
  ipcMain.handle('session:create', () => {
    const sess = sessions.createSession()
    return {
      sessionId: sess.sessionId,
      doc: sess.store.getDocument()
    }
  })
  ipcMain.handle('session:switch', (_e, sessionId: unknown) => {
    const validId = parseOrThrow(SessionIdSchema, sessionId, 'session:switch')
    const sess = sessions.setActiveSession(validId)
    sendToRenderer('kernel:status', sess.kernelStatus)
    return {
      sessionId: sess.sessionId,
      doc: sess.store.getDocument(),
      kernelStatus: sess.kernelStatus,
      pythonPath: sess.pythonPath
    }
  })
  ipcMain.handle('session:close', async (_e, sessionId: unknown) => {
    const validId = parseOrThrow(SessionIdSchema, sessionId, 'session:close')
    const draftId = sessions.getSession(validId)?.store.getDocument().id
    await followNow(validId)
    await coordinator.stopKernel(validId).catch(() => {})
    const closed = sessions.closeSession(validId)
    // Closing is a decision: the UI has already offered to save
    if (closed && draftId) vault.discardDraft(draftId)
    return closed
  })

  // Discipline
  ipcMain.handle('discipline:get', () => discipline.getSnapshot(sessions.getActiveSessionId()))
  // Everything so far in it: what an export writes, and the notes after it, come from this
  ipcMain.handle('discipline:settled', () => discipline.settled(sessions.getActiveSessionId()))
  ipcMain.handle('ledger:clear', () => {
    ledger.clear()
    history.clear()
  })

  // Cell history
  ipcMain.handle('history:cell', (_e, cellId: unknown) =>
    history.versions(active().store.getDocument().id, parseOrThrow(CellIdSchema, cellId, 'history:cell'))
  )
  ipcMain.handle('history:checkpoint', (_e, cellId: unknown) => {
    const doc = active().store.getDocument()
    const cell = active().store.getCell(parseOrThrow(CellIdSchema, cellId, 'history:checkpoint'))
    return cell ? history.checkpoint(doc.id, cell, 'saved', doc.cells.indexOf(cell)) : false
  })
  ipcMain.handle('history:restore', (_e, cellId: unknown, versionId: unknown) => {
    const args = parseOrThrow(CellVersionArgsSchema, { cellId, versionId }, 'history:restore')
    history.restore(active(), args.cellId, args.versionId)
  })
  ipcMain.handle('history:rollback', (_e, cellId: unknown) =>
    history.rollback(active(), parseOrThrow(CellIdSchema, cellId, 'history:rollback'))
  )
  ipcMain.handle('history:deleted', () => history.deleted(active().store.getDocument()))
  ipcMain.handle('history:recover', (_e, cellId: unknown) =>
    history.recover(active(), parseOrThrow(CellIdSchema, cellId, 'history:recover'))
  )

  // Notebook git
  ipcMain.handle('git:status', () => desk.status(active()))
  ipcMain.handle('git:init', () => desk.init(active()))
  ipcMain.handle('git:log', () => desk.log(active()))
  ipcMain.handle('git:changes-in', (_e, hash: unknown) => desk.changesIn(active(), parseOrThrow(CommitHashSchema, hash, 'git:changes-in')))
  ipcMain.handle('git:commit', (_e, message: unknown) => desk.commit(active(), parseOrThrow(CommitMessageSchema, message, 'git:commit')))
  ipcMain.handle('git:restore', (_e, hash: unknown) => desk.restore(active(), parseOrThrow(CommitHashSchema, hash, 'git:restore')))
  ipcMain.handle('git:take', () => desk.take(active()))
  ipcMain.handle('git:keep-mine', () => desk.keepMine(active()))
  ipcMain.handle('git:branches', () => desk.branches(active()))
  ipcMain.handle('git:create-branch', (_e, name: unknown) => desk.createBranch(active(), parseOrThrow(BranchNameSchema, name, 'git:create-branch')))
  ipcMain.handle('git:delete-branch', (_e, name: unknown) => desk.deleteBranch(active(), parseOrThrow(BranchNameSchema, name, 'git:delete-branch')))
  ipcMain.handle('git:switch-branch', (_e, name: unknown) => desk.switchBranch(active(), parseOrThrow(BranchNameSchema, name, 'git:switch-branch')))
  ipcMain.handle('git:merge-preview', (_e, name: unknown, choices: unknown) => {
    const args = parseOrThrow(MergeArgsSchema, { name, choices }, 'git:merge-preview')
    return desk.previewMerge(active(), args.name, args.choices)
  })
  ipcMain.handle('git:merge', (_e, name: unknown, choices: unknown, head: unknown, other: unknown) => {
    const args = parseOrThrow(MergeFinishSchema, { name, choices, head, other }, 'git:merge')
    return desk.merge(active(), args.name, args.choices, args.head, args.other)
  })
  // A checkout or pull in a terminal is told at once, wherever the person is
  const outsideWatch = new OutsideWatch({
    check: async (sessionId) => {
      const sess = sessions.getSession(sessionId)
      if (!sess?.store.getDocument().filePath) return null
      const s = await desk.status(sess)
      return s.outside ? { file: s.file, kind: s.outside.kind } : null
    },
    tell: (sessionId, o) => sendToRenderer('git:outside', { sessionId, ...o })
  })
  const followOpen = (): void => outsideWatch.follow(sessions.listSummaries().map((s) => ({ sessionId: s.sessionId, filePath: s.filePath })))
  sessions.on('sessions_changed', followOpen)
  followOpen()
  app.on('will-quit', () => outsideWatch.dispose())
  ipcMain.handle('git:remote', () => desk.remote(active()))
  ipcMain.handle('git:trust', (_e, fingerprint: unknown) => desk.trust(active(), parseOrThrow(FingerprintSchema, fingerprint, 'git:trust')))
  ipcMain.handle('git:untrust', () => desk.untrust(active()))
  ipcMain.handle('git:fetch', () => desk.fetch(active()))
  ipcMain.handle('git:push', () => desk.push(active()))
  ipcMain.handle('git:asides', () => desk.asides(active()))
  ipcMain.handle('git:set-aside', (_e, message: unknown) => desk.setAside(active(), parseOrThrow(AsideMessageSchema, message, 'git:set-aside')))
  ipcMain.handle('git:bring-back', (_e, hash: unknown, choices: unknown) => {
    const args = parseOrThrow(BringBackSchema, { hash, choices }, 'git:bring-back')
    return desk.bringBack(active(), args.hash, args.choices)
  })
  ipcMain.handle('git:drop-aside', (_e, hash: unknown) => desk.dropAside(active(), parseOrThrow(CommitHashSchema, hash, 'git:drop-aside')))
  // The .nb.py follows the notebook once it is saved
  sessions.on('session_document_changed', ({ sessionId, doc }: { sessionId: string; doc: NotebookDocument }) => {
    const path = doc.filePath
    if (!path || doc.dirty) return
    clearTimeout(followers.get(sessionId))
    followers.set(sessionId, setTimeout(() => void followNow(sessionId), 300))
  })

  // Export
  let lastExport: string | null = null
  const target = async (ext: string, filter: string, marked: boolean): Promise<string | null> => {
    const doc = active().store.getDocument()
    if (!doc.filePath) throw new Error('Save this notebook first.')
    const stem = doc.filePath.replace(/\.ipynb$/i, '')
    const path = ext === 'ipynb' ? `${stem} clean.ipynb` : `${stem}.${ext}`
    const free = marked ? await freePath(doc.filePath, ext) : existsSync(path) ? null : path
    if (free) return free
    const res = await dialog.showSaveDialog({ defaultPath: path, filters: [{ name: filter, extensions: [ext] }] })
    return res.canceled || !res.filePath ? null : res.filePath
  }
  ipcMain.handle('export:run', async (_e, format: unknown, html: unknown): Promise<ExportResult | null> => {
    const kind = parseOrThrow(ExportFormatSchema, format, 'export:run')
    const sess = active()
    const doc = sess.store.getDocument()
    const done = (path: string, notes: string[] = [], pins: string[] = []): ExportResult => {
      lastExport = path
      return { path, notes, pins }
    }
    if (kind === 'py') {
      const path = await target('py', 'Python', true)
      if (!path) return null
      const built = await buildScript({
        doc,
        // Settled: an edit made just before exporting is in it
        snapshot: await discipline.settled(sess.sessionId),
        pythonPath: sess.pythonPath ?? coordinator.getDefaultPythonPath(),
        scriptPath: analyzer.scriptPath()
      })
      await writeScript(path, built.script)
      return done(path, built.notes, built.pins)
    }
    if (kind === 'html' || kind === 'pdf') {
      const page = parseOrThrow(ExportHtmlSchema, html, 'export:run.html')
      const path = await target(kind, kind === 'pdf' ? 'PDF' : 'Web page', kind === 'html')
      if (!path) return null
      if (kind === 'html') await writeScript(path, page, 'html')
      else await fs.writeFile(path, await toPdf(page))
      // The page carries its marks; say them here too, from the same snapshot rules
      const settledNow = await discipline.settled(sess.sessionId)
      return done(path, [...doubtNotes(doubts(doc.cells, settledNow)), savedNote(doc.cells, settledNow)].filter((n): n is string => !!n))
    }
    if (kind === 'md') {
      const path = await target('md', 'Markdown', true)
      if (!path) return null
      const folder = `${basename(path).replace(/\.md$/i, '')}_files`
      const snapshot = await discipline.settled(sess.sessionId)
      const { markdown, images } = toMarkdown(doc, folder, snapshot)
      if (images.length) {
        await fs.mkdir(join(dirname(path), folder), { recursive: true })
        for (const i of images) await fs.writeFile(join(dirname(path), folder, i.name), i.data)
      }
      await writeScript(path, markdown, 'md')
      return done(path, [...doubtNotes(doubts(doc.cells, snapshot)), savedNote(doc.cells, snapshot)].filter((n): n is string => !!n))
    }
    const path = await target('ipynb', 'Jupyter Notebook', false)
    if (!path) return null
    if (path === doc.filePath) throw new Error('Choose another name: this would replace the notebook itself.')
    await fs.writeFile(path, cleanNotebook(sess.store.serializeDocument()), 'utf8')
    return done(path)
  })
  ipcMain.handle('export:reveal', () => {
    if (lastExport) shell.showItemInFolder(lastExport)
  })

  // Agent chat
  mcpServer.on('activity', (a) => {
    // An end always goes, or a halo started before a tab switch would stay for good
    if (a.phase === 'end' || a.sessionId === sessions.getActiveSessionId()) sendToRenderer('agent:activity', a)
  })
  mcpServer.on('change', (c) => sendToRenderer('agent:change', c))
  agentChat.on('event', (event) => {
    sendToRenderer('agent:event', event)
    // Others that connect later get the full set again
    if (event.type === 'finished') void saveMcpUrl()
  })
  ipcMain.handle('agent:send', async (_e, payload: unknown) => {
    const send = parseOrThrow(AgentSendSchema, payload, 'agent:send')
    const binary = cliPath(send.agentId)
    const mcpUrl = mcpServer.urlFor(send.mode === 'ask' ? 'read' : 'edit')
    if (!binary) throw new Error('That agent was not found on this machine.')
    if (!mcpUrl) throw new Error('The notebook connection is off.')
    if (agentChat.running || agentStarting) throw new Error('An agent is already working. Stop it first.')
    const doc = active().store.getDocument()
    const at = doc.cells.findIndex((c) => c.id === send.cellId)
    agentStarting = true
    try {
      await writeMcpUrl(() => (quitting ? null : mcpUrl))
      if (quitting) return
      agentChat.send({
        ...send,
        binary,
        cwd: doc.filePath ? dirname(doc.filePath) : null,
        proxyPath: stdioProxyPath(),
        mcpUrl,
        notebookName: doc.name,
        cell: at >= 0 ? { number: at + 1, source: doc.cells[at].source } : null
      })
    } finally {
      agentStarting = false
      // Only where it did not start
      void saveMcpUrl()
    }
  })
  ipcMain.handle('agent:models', (_e, id: unknown) => {
    const agent = parseOrThrow(AgentIdSchema, id, 'agent:models')
    const binary = cliPath(agent)
    if (!binary) throw new Error('That agent was not found on this machine.')
    return listModels(agent, binary)
  })
  ipcMain.handle('agent:cancel', (_e, runId: unknown) => agentChat.cancel(parseOrThrow(RunIdSchema, runId, 'agent:cancel')))
  ipcMain.handle('agent:chats', (_e, notebookId: unknown) => persistence.listChats(parseOrThrow(CellIdSchema, notebookId, 'agent:chats')))
  ipcMain.handle('agent:load', (_e, chatId: unknown) => persistence.getChat(parseOrThrow(ChatIdSchema, chatId, 'agent:load')))
  ipcMain.handle('agent:save', (_e, chat: unknown) => persistence.saveChat(parseOrThrow(ChatSaveSchema, chat, 'agent:save')))
  ipcMain.handle('agent:rename-chat', (_e, chatId: unknown, title: unknown) =>
    persistence.renameChat(parseOrThrow(ChatIdSchema, chatId, 'agent:rename-chat.chatId'), parseOrThrow(ChatTitleSchema, title, 'agent:rename-chat.title'))
  )
  ipcMain.handle('agent:delete-chat', (_e, chatId: unknown) => {
    const id = parseOrThrow(ChatIdSchema, chatId, 'agent:delete-chat')
    const kept = sessionsOf(persistence.getChat(id))
    persistence.deleteChat(id)
    // The agents' own copies go too, but never hold up or fail the delete
    void forgetSessions(kept, cliPath).catch(() => undefined)
  })
  ipcMain.handle('cli:connect-command', (_e, id: unknown) => {
    const c = connectCommand(parseOrThrow(CliIdSchema, id, 'cli:connect-command'), stdioProxyPath())
    return c ? [c.command, ...c.args].join(' ') : null
  })
  ipcMain.handle('cli:connect', (_e, id: unknown) => connectCli(parseOrThrow(CliIdSchema, id, 'cli:connect'), stdioProxyPath()))

  // Persistence (SQLite)
  ipcMain.handle('persistence:recent-notebooks', () => persistence.listRecentNotebooks(20))
  ipcMain.handle('persistence:get-preferences', () => persistence.getAllPreferences())
  ipcMain.handle('persistence:set-preference', (_e, key: unknown, value: unknown) => {
    const validKey = parseOrThrow(PreferenceKeySchema, key, 'persistence:set-preference.key')
    persistence.setPreference(
      validKey,
      parseOrThrow(PreferenceValueSchema, value, 'persistence:set-preference.value')
    )
    return { ok: true }
  })
  ipcMain.handle('persistence:recovery-snapshots', () => persistence.listRecoverySnapshots())

  // Vault
  ipcMain.handle('vault:list', () => vault.list())
  ipcMain.handle('vault:choose-folder', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choose a vault folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return false
    vault.setRoot(res.filePaths[0])
    return true
  })
  ipcMain.handle('vault:create', async (_e, name: unknown, folder: unknown) => {
    const args = parseOrThrow(VaultCreateArgsSchema, { name, folder }, 'vault:create')
    const sess = await vault.create(args.name, args.folder)
    warmKernel(sess)
    return sess.store.getDocument()
  })
  ipcMain.handle('vault:rename', (_e, path: unknown, name: unknown) => {
    const args = parseOrThrow(VaultRenameArgsSchema, { path, name }, 'vault:rename')
    return vault.rename(args.path, args.name)
  })
  ipcMain.handle('vault:duplicate', (_e, path: unknown) =>
    vault.duplicate(parseOrThrow(FilePathSchema, path, 'vault:duplicate'))
  )
  ipcMain.handle('vault:trash', (_e, path: unknown) =>
    vault.trash(parseOrThrow(FilePathSchema, path, 'vault:trash'))
  )
  ipcMain.handle('vault:reveal', async (_e, path: unknown) => {
    const valid = parseOrThrow(FilePathSchema, path, 'vault:reveal')
    await vault.assertKnown(valid)
    shell.showItemInFolder(valid)
  })
  ipcMain.handle('vault:pin', (_e, path: unknown, on: unknown) =>
    vault.pin(parseOrThrow(FilePathSchema, path, 'vault:pin'), on === true)
  )
  ipcMain.handle('vault:forget', (_e, path: unknown) =>
    vault.forget(parseOrThrow(FilePathSchema, path, 'vault:forget'))
  )
  ipcMain.handle('vault:recover', (_e, id: unknown) => {
    vault.recover(parseOrThrow(CellIdSchema, id, 'vault:recover'))
  })
  ipcMain.handle('vault:discard-draft', (_e, id: unknown) =>
    vault.discardDraft(parseOrThrow(CellIdSchema, id, 'vault:discard-draft'))
  )

  // Notebook operations (operate on active session)
  ipcMain.handle('notebook:get', () => {
    sentDoc = newest = active().store.getDocument()
    return sentDoc
  })
  ipcMain.handle('notebook:new', () => {
    const sess = sessions.createSession()
    return sess.store.getDocument()
  })
  ipcMain.handle('notebook:open-dialog', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Notebooks', extensions: ['ipynb', 'nb.py', 'py'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const chosen = res.filePaths[0]
    const sess = await sessions.openFileInSession(/\.py$/i.test(chosen) ? await pyCopy.openable(chosen) : chosen, true)
    warmKernel(sess)
    return sess.store.getDocument()
  })
  ipcMain.handle('notebook:open-path', async (_e, filePath: unknown) => {
    const validPath = parseOrThrow(FilePathSchema, filePath, 'notebook:open-path')
    await vault.assertKnown(validPath)
    const sess = await sessions.openFileInSession(isCopy(validPath) ? await pyCopy.openable(validPath) : validPath, true)
    warmKernel(sess)
    return sess.store.getDocument()
  })
  ipcMain.handle('notebook:save', async () => {
    const { store, sessionId } = active()
    const doc = store.getDocument()
    if (doc.filePath) {
      return store.saveFile(doc.filePath)
    }
    const res = await dialog.showSaveDialog({
      defaultPath: doc.name,
      filters: [{ name: 'Jupyter Notebook', extensions: ['ipynb'] }]
    })
    if (res.canceled || !res.filePath) return null
    sessions.assertNotOpenElsewhere(res.filePath, sessionId)
    return store.saveFile(res.filePath)
  })
  ipcMain.handle('notebook:save-as', async () => {
    const { store, sessionId } = active()
    const doc = store.getDocument()
    const res = await dialog.showSaveDialog({
      defaultPath: doc.name,
      filters: [{ name: 'Jupyter Notebook', extensions: ['ipynb'] }]
    })
    if (res.canceled || !res.filePath) return null
    sessions.assertNotOpenElsewhere(res.filePath, sessionId)
    return store.saveFile(res.filePath)
  })
  ipcMain.handle('notebook:update-tundra-metadata', (_e, patch: unknown) => {
    const validPatch = parseOrThrow(
      UpdateTundraMetadataPatchSchema,
      patch,
      'notebook:update-tundra-metadata'
    )
    // Identity and interpreters are the main process's to decide
    const { notebookId: _id, environment, ...rest } = validPatch as Partial<TundraNotebookMetadata>
    const gpu = environment?.gpuMode && { environment: { ...active().store.getDocument().metadata.tundra!.environment, gpuMode: environment.gpuMode } }
    return active().store.updateTundraMetadata({ ...rest, ...gpu }, true)
  })

  ipcMain.handle('notebook:insert-cell', (_e, index: unknown, cellType: unknown, source: unknown) => {
    const args = parseOrThrow(
      InsertCellArgsSchema,
      { index, cellType, source },
      'notebook:insert-cell'
    )
    return active().store.insertCell(args.index, args.cellType, args.source, 'user')
  })
  ipcMain.handle('notebook:update-cell', (_e, cellId: unknown, source: unknown, base: unknown) => {
    const args = parseOrThrow(UpdateCellArgsSchema, { cellId, source, base: base ?? undefined }, 'notebook:update-cell')
    const { store } = active()
    const now = store.getCell(args.cellId)?.source
    // Typed into an older copy (an agent changed the cell meanwhile): keep both, or keep the newer text
    const text = args.base === undefined || now === undefined || now === args.base ? args.source : rebaseEdit(args.base, args.source, now)
    if (text !== null && text !== now) store.updateCellSource(args.cellId, text, 'user')
    return { revision: store.getDocument().revision ?? 0 }
  })
  ipcMain.handle('notebook:update-cell-type', (_e, cellId: unknown, cellType: unknown) => {
    const args = parseOrThrow(
      UpdateCellTypeArgsSchema,
      { cellId, cellType },
      'notebook:update-cell-type'
    )
    return active().store.updateCellType(args.cellId, args.cellType)
  })
  ipcMain.handle('notebook:delete-cell', (_e, cellId: unknown) => {
    const validId = parseOrThrow(CellIdSchema, cellId, 'notebook:delete-cell')
    return active().store.deleteCell(validId)
  })
  ipcMain.handle('notebook:move-cell', (_e, cellId: unknown, direction: unknown) => {
    const args = parseOrThrow(MoveCellArgsSchema, { cellId, direction }, 'notebook:move-cell')
    return active().store.moveCell(args.cellId, args.direction)
  })
  ipcMain.handle('notebook:clear-outputs', () => active().store.clearAllOutputs())

  // uv & Environment operations
  ipcMain.handle('uv:get-status', () => uvManager.getStatus())
  ipcMain.handle('uv:bootstrap', () => uvManager.bootstrap())
  ipcMain.handle('uv:discover-envs', async () => {
    const doc = active().store.getDocument()
    const dir = doc.filePath ? dirname(doc.filePath) : undefined
    const managedEnvDir = doc.metadata.tundra?.environment.managedEnvDir
    const found = await uvManager.discoverEnvironments(dir, managedEnvDir)
    for (const e of found) pythons.add(e.pythonPath)
    return found
  })
  ipcMain.handle('uv:create-notebook-env', async (_e, pythonVersion?: unknown) => {
    const { pythonVersion: validVer } = parseOrThrow(
      CreateNotebookEnvArgsSchema,
      { pythonVersion },
      'uv:create-notebook-env'
    )
    const store = active().store
    const doc = store.getDocument()
    const env = await uvManager.createNotebookEnv(doc.id, validVer)
    pythons.add(env.pythonPath)
    const managedEnvDir = uvManager.getNotebookEnvDir(doc.id)
    // Making it takes a while, and the notebook goes on
    if (store.disposed || store.getDocument().id !== doc.id) return env
    const current = store.getDocument().metadata.tundra
    store.updateTundraMetadata(
      {
        environment: {
          gpuMode: 'auto',
          packages: [],
          ...current?.environment,
          pythonPath: env.pythonPath,
          envKind: env.kind,
          pythonVersion: env.version,
          managedEnvDir
        }
      },
      true
    )
    return env
  })
  ipcMain.handle('uv:list-packages', (_e, pythonPath: unknown) => {
    const validPath = trustedPython(parseOrThrow(FilePathSchema, pythonPath, 'uv:list-packages'))
    return uvManager.listInstalledPackages(validPath)
  })
  ipcMain.handle('uv:package-map', (_e, pythonPath: unknown) => {
    const sess = active()
    const doc = sess.store.getDocument()
    const modules = Object.values(discipline.getSnapshot(sess.sessionId)?.sequence?.modules ?? {}).flat()
    return packageMap(
      trustedPython(parseOrThrow(FilePathSchema, pythonPath, 'uv:package-map')),
      analyzer.scriptPath(),
      [...new Set(modules)],
      doc.filePath ? dirname(doc.filePath) : null
    )
  })
  ipcMain.handle('uv:install-packages', async (_e, pythonPath: unknown, packages: unknown) => {
    const args = parseOrThrow(
      InstallPackagesArgsSchema,
      { pythonPath, packages },
      'uv:install-packages'
    )
    const { store } = active()
    const { id } = store.getDocument()
    const res = await uvManager.installPackages(trustedPython(args.pythonPath), args.packages)
    if (res.ok && !store.disposed && store.getDocument().id === id) store.recordInstalledPackages(args.packages)
    return res
  })
  ipcMain.handle('uv:uninstall-packages', (_e, pythonPath: unknown, packages: unknown) => {
    const args = parseOrThrow(
      InstallPackagesArgsSchema,
      { pythonPath, packages },
      'uv:uninstall-packages'
    )
    return uvManager.uninstallPackages(trustedPython(args.pythonPath), args.packages)
  })
  ipcMain.handle('uv:export-requirements', (_e, pythonPath: unknown) => {
    const validPath = trustedPython(parseOrThrow(FilePathSchema, pythonPath, 'uv:export-requirements'))
    return uvManager.exportRequirements(validPath)
  })
  ipcMain.handle('uv:sync-requirements', (_e, pythonPath: unknown, requirementsText: unknown) => {
    const args = parseOrThrow(
      SyncRequirementsArgsSchema,
      { pythonPath, requirementsText },
      'uv:sync-requirements'
    )
    return uvManager.syncRequirements(trustedPython(args.pythonPath), args.requirementsText)
  })
  ipcMain.handle('uv:detect-gpu', () => uvManager.detectGpuHardware())

  // Kernel operations (scoped to active session)
  ipcMain.handle('kernel:get-status', () => {
    const sess = active()
    return {
      status: sess.kernelStatus,
      pythonPath: sess.pythonPath
    }
  })
  ipcMain.handle(
    'kernel:start',
    (_e, pythonPath: unknown, gpuMode?: unknown, kernelspecName?: unknown) => {
      const args = parseOrThrow(
        StartKernelArgsSchema,
        { pythonPath, gpuMode, kernelspecName },
        'kernel:start'
      )
      const sess = active()
      const doc = sess.store.getDocument()
      const cwd = doc.filePath ? dirname(doc.filePath) : process.cwd()
      return coordinator.startKernel(
        sess.sessionId,
        trustedPython(args.pythonPath),
        cwd,
        args.gpuMode,
        args.kernelspecName
      )
    }
  )
  const serverAt = (address: unknown, channel: string): RemoteServer => {
    const server = parseServer(parseOrThrow(ServerAddressSchema, address, channel))
    if ('problem' in server) throw new Error(server.problem)
    return server
  }
  ipcMain.handle('kernel:server-kernels', async (_e, address: unknown) => {
    const server = serverAt(address, 'kernel:server-kernels')
    return { label: server.label, kernels: await coordinator.serverKernels(server) }
  })
  ipcMain.handle('kernel:connect', async (_e, address: unknown, join: unknown) => {
    const server = serverAt(address, 'kernel:connect')
    if (join !== undefined && join !== null) server.join = parseOrThrow(KernelIdSchema, join, 'kernel:connect')
    await coordinator.startRemote(active().sessionId, server)
    return server.label
  })
  // The other machine's Python, asked through its kernel
  ipcMain.handle('kernel:packages', () => {
    const sess = active()
    const modules = Object.values(discipline.getSnapshot(sess.sessionId)?.sequence?.modules ?? {}).flat()
    return coordinator.remotePackages(sess.sessionId, [...new Set(modules)])
  })
  ipcMain.handle('kernel:pip', async (_e, action: unknown, packages: unknown) => {
    const how = parseOrThrow(PipActionSchema, action, 'kernel:pip')
    const names = parseOrThrow(PackageListSchema, packages, 'kernel:pip')
    const { store, sessionId } = active()
    const { id } = store.getDocument()
    const res = await coordinator.remotePip(sessionId, how, names)
    if (how === 'install' && res.ok && !store.disposed && store.getDocument().id === id) store.recordInstalledPackages(names)
    return res
  })
  ipcMain.handle('kernel:files', (_e, path: unknown) => coordinator.remoteFiles(active().sessionId, parseOrThrow(RemotePathSchema, path, 'kernel:files')))
  ipcMain.handle('kernel:run-cell', (_e, cellId: unknown) => {
    const validId = parseOrThrow(CellIdSchema, cellId, 'kernel:run-cell')
    return coordinator.enqueueCell(active().sessionId, validId)
  })
  ipcMain.handle('kernel:run-cells', (_e, cellIds: unknown) => {
    const ids = parseOrThrow(CellIdListSchema, cellIds, 'kernel:run-cells')
    return coordinator.enqueueCells(active().sessionId, ids)
  })
  ipcMain.handle('kernel:complete', (_e, code: unknown, cursorPos: unknown) => {
    const args = parseOrThrow(CompleteCodeArgsSchema, { code, cursorPos }, 'kernel:complete')
    return coordinator.complete(active().sessionId, args.code, args.cursorPos)
  })
  ipcMain.handle('kernel:inspect-variables', () =>
    coordinator.inspectVariables(active().sessionId)
  )
  ipcMain.handle('kernel:variable-details', (_e, names: unknown) => coordinator.variableDetails(active().sessionId, parseOrThrow(VariableNamesSchema, names, 'kernel:variable-details')))
  ipcMain.handle('kernel:memory', () => coordinator.kernelMemory(active().sessionId))
  ipcMain.handle('kernel:free-memory', () => coordinator.freeMemory(active().sessionId))
  ipcMain.handle('history:outputs', (_e, cellId: unknown, versionId: unknown) => {
    const args = parseOrThrow(CellVersionArgsSchema, { cellId, versionId }, 'history:outputs')
    return history.outputsOf(active().store.getDocument().id, args.cellId, args.versionId)
  })
  ipcMain.handle('kernel:list-kernelspecs', () => coordinator.listKernelspecs())
  ipcMain.handle('kernel:input-reply', (_e, sessionId: unknown, value: unknown) => {
    const args = parseOrThrow(InputReplyArgsSchema, { sessionId, value }, 'kernel:input-reply')
    inputs.delete(args.sessionId)
    return coordinator.sendInputReply(args.sessionId, args.value)
  })
  ipcMain.handle('kernel:interrupt', () => coordinator.interruptKernel(active().sessionId))
  ipcMain.handle('kernel:restart', () => coordinator.restartKernel(active().sessionId))
  ipcMain.handle('kernel:force-kill', () => coordinator.forceKillKernel(active().sessionId))

  // MCP & CLI discovery
  ipcMain.handle('mcp:get-status', () => mcpServer.getStatus())
  ipcMain.handle('cli:discover', () => discoverInstalledClis(stdioProxyPath()))
  ipcMain.handle('cli:launch', (_e, cli: unknown) => {
    const validCli = parseOrThrow(LaunchCliSchema, cli, 'cli:launch')
    const program = validCli === 'shell' ? null : cliPath(validCli)
    if (validCli !== 'shell' && !program) throw new Error('That agent was not found on this machine.')
    const mcpStatus = mcpServer.getStatus()
    const store = active().store
    const doc = store.getDocument()
    if (!mcpStatus.url) throw new Error('Inbuilt MCP server is not running.')
    store.updateTundraMetadata({
      ai: {
        autoSaveOnMcpEdit: doc.metadata.tundra?.ai.autoSaveOnMcpEdit ?? false,
        lastHookedCli: validCli
      }
    })
    void saveMcpUrl()
    ptyManager.launch({
      cli: program ? { id: validCli, path: program } : 'shell',
      mcpUrl: mcpStatus.url,
      notebookPath: doc.filePath,
      notebookName: doc.name
    })
    return { launched: true }
  })
  ipcMain.on('pty:write', (_e, data: unknown) => {
    if (typeof data === 'string') ptyManager.write(data)
  })
  ipcMain.on('pty:resize', (_e, cols: unknown, rows: unknown) => {
    const res = PtyResizeArgsSchema.safeParse({ cols, rows })
    if (res.success) ptyManager.resize(res.data.cols, res.data.rows)
  })
  ipcMain.handle('pty:kill', () => ptyManager.kill())
}

app.whenReady().then(async () => {
  // The app draws its own menus; macOS still needs a system menu for standard shortcuts
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  registerIpc()
  createWindow()

  const { url } = await mcpServer.start()
  await fs.mkdir(dirname(MCP_URL_FILE), { recursive: true }).catch(() => {})
  if (url) await saveMcpUrl()

  void uvManager.bootstrap().then(() => {
    const sess = sessions.getActiveSession()
    if (sess.store.getDocument().filePath) warmKernel(sess)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  // On macOS the app stays, so its services must too
  if (process.platform === 'darwin') void sessions.flushAll()
  else app.quit()
})

/** After the last window, however the app was told to quit. */
async function tearDown(): Promise<void> {
  quitting = true
  await sessions.flushAll()
  for (const id of [...followers.keys()]) await followNow(id)
  // Nothing more is asked of what is taken down next
  await mcpServer.stop()
  sessions.disposeAll()
  ptyManager.kill()
  agentChat.dispose()
  await forgetOutputs()
  await urlWrites
  await fs.rm(MCP_URL_FILE, { force: true }).catch(() => {})
  await coordinator.shutdownAll()
  discipline.dispose()
  analyzer.dispose()
  arctic.dispose()
  persistence.close()
}
let tornDown: Promise<void> | null = null
let ended = false
app.on('will-quit', (event) => {
  if (ended) return
  event.preventDefault()
  tornDown ??= tearDown()
    .catch(() => {})
    .then(() => {
      ended = true
      app.quit()
    })
})
