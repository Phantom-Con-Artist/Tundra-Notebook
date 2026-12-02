import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type { TundraEvent } from '@shared/contracts/events'
import type { CellState, DisciplineSnapshot } from '@shared/discipline'
import type { AgentActivity, AgentChange, AgentEvent, AgentId, AgentModel, AgentSend, ChatInfo, ChatSave } from '@shared/agent'
import type { KernelMemory, VariableDetail } from '@shared/memory'
import type { CellChange, CellConflict, CellVersion, DeletedCell, ExportResult, GitBranch, GitCommit, GitStatus, MergeChoices, MergePreview, RemoteFacts, SetAside } from '@shared/history'
import type { DocumentUpdate } from '@shared/doc-patch'
import type { VaultListing } from '@shared/vault'
import type { RemoteFolder, ServerKernel } from '@shared/remote'
import type {
  CellOutput,
  CellType,
  CompletionResult,
  DiscoveredCLI,
  GpuHardwareInfo,
  InputRequestEvent,
  InstalledPackage,
  KernelStatus,
  KernelVariableInfo,
  KernelspecInfo,
  McpServerStatus,
  NotebookCell,
  NotebookDocument,
  PackageMap,
  PythonEnvironment,
  SessionSummary,
  SystemTelemetry,
  TundraNotebookMetadata,
  UvBootstrapStatus
} from '@shared/types'

export const tundraApi = {
  // Window
  platform: process.platform,
  windowAction: (action: 'minimize' | 'maximize' | 'close'): void =>
    ipcRenderer.send('window:action', action),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
  onMaximized: (cb: (maximized: boolean) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, m: boolean) => cb(m)
    ipcRenderer.on('window:maximized', handler)
    return () => ipcRenderer.off('window:maximized', handler)
  },

  /** One step in or out; 0 puts it back to 100%. */
  zoom: (step: 1 | -1 | 0): void =>
    webFrame.setZoomLevel(step === 0 ? 0 : Math.max(-3, Math.min(6, webFrame.getZoomLevel() + step * 0.5))),

  // Sessions
  listSessions: (): Promise<SessionSummary[]> => ipcRenderer.invoke('session:list'),
  createSession: (): Promise<{ sessionId: string; doc: NotebookDocument }> =>
    ipcRenderer.invoke('session:create'),
  switchSession: (
    sessionId: string
  ): Promise<{
    sessionId: string
    doc: NotebookDocument
    kernelStatus: KernelStatus
    pythonPath: string | null
  }> => ipcRenderer.invoke('session:switch', sessionId),
  closeSession: (sessionId: string): Promise<boolean> =>
    ipcRenderer.invoke('session:close', sessionId),

  // Discipline
  getDiscipline: (): Promise<DisciplineSnapshot | null> => ipcRenderer.invoke('discipline:get'),
  settledDiscipline: (): Promise<DisciplineSnapshot | null> => ipcRenderer.invoke('discipline:settled'),
  getTabStates: (): Promise<Record<string, CellState>> => ipcRenderer.invoke('discipline:get-tabs'),
  onTabStates: (cb: (states: Record<string, CellState>) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, s: Record<string, CellState>) => cb(s)
    ipcRenderer.on('discipline:tabs', handler)
    return () => ipcRenderer.off('discipline:tabs', handler)
  },
  clearHistory: (): Promise<void> => ipcRenderer.invoke('ledger:clear'),
  onDisciplineUpdated: (cb: (snapshot: DisciplineSnapshot | null) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, s: DisciplineSnapshot | null) => cb(s)
    ipcRenderer.on('discipline:updated', handler)
    return () => ipcRenderer.off('discipline:updated', handler)
  },

  // Cell history
  cellVersions: (cellId: string): Promise<CellVersion[]> => ipcRenderer.invoke('history:cell', cellId),
  checkpointCell: (cellId: string): Promise<boolean> => ipcRenderer.invoke('history:checkpoint', cellId),
  restoreCell: (cellId: string, versionId: string): Promise<void> => ipcRenderer.invoke('history:restore', cellId, versionId),
  rollbackCell: (cellId: string): Promise<boolean> => ipcRenderer.invoke('history:rollback', cellId),
  deletedCells: (): Promise<DeletedCell[]> => ipcRenderer.invoke('history:deleted'),
  recoverCell: (cellId: string): Promise<void> => ipcRenderer.invoke('history:recover', cellId),

  // Notebook git
  gitStatus: (): Promise<GitStatus> => ipcRenderer.invoke('git:status'),
  gitInit: (): Promise<void> => ipcRenderer.invoke('git:init'),
  gitLog: (): Promise<GitCommit[]> => ipcRenderer.invoke('git:log'),
  gitChangesIn: (hash: string): Promise<CellChange[]> => ipcRenderer.invoke('git:changes-in', hash),
  gitCommit: (message: string): Promise<GitCommit> => ipcRenderer.invoke('git:commit', message),
  gitBranches: (): Promise<GitBranch[]> => ipcRenderer.invoke('git:branches'),
  gitCreateBranch: (name: string): Promise<void> => ipcRenderer.invoke('git:create-branch', name),
  gitSwitchBranch: (name: string): Promise<void> => ipcRenderer.invoke('git:switch-branch', name),
  gitDeleteBranch: (name: string): Promise<void> => ipcRenderer.invoke('git:delete-branch', name),
  gitMergePreview: (name: string, choices: Record<string, MergeChoices>): Promise<MergePreview> => ipcRenderer.invoke('git:merge-preview', name, choices),
  gitMerge: (name: string, choices: Record<string, MergeChoices>, head: string, other: string): Promise<void> => ipcRenderer.invoke('git:merge', name, choices, head, other),
  /** The remote, as known without asking it; trust; and the steps that run real git. */
  gitRemote: (): Promise<RemoteFacts> => ipcRenderer.invoke('git:remote'),
  gitTrust: (fingerprint: string): Promise<void> => ipcRenderer.invoke('git:trust', fingerprint),
  gitUntrust: (): Promise<void> => ipcRenderer.invoke('git:untrust'),
  gitFetch: (): Promise<RemoteFacts> => ipcRenderer.invoke('git:fetch'),
  gitPush: (): Promise<void> => ipcRenderer.invoke('git:push'),
  /** A notebook's git file was changed outside Tundra, by a checkout or pull in a terminal. */
  onGitOutside: (cb: (o: { sessionId: string; file: string; kind: string }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, o: { sessionId: string; file: string; kind: string }) => cb(o)
    ipcRenderer.on('git:outside', handler)
    return () => ipcRenderer.off('git:outside', handler)
  },
  gitAsides: (): Promise<SetAside[]> => ipcRenderer.invoke('git:asides'),
  gitSetAside: (message: string): Promise<void> => ipcRenderer.invoke('git:set-aside', message),
  gitBringBack: (hash: string, choices: MergeChoices): Promise<CellConflict[]> => ipcRenderer.invoke('git:bring-back', hash, choices),
  gitDropAside: (hash: string): Promise<void> => ipcRenderer.invoke('git:drop-aside', hash),
  gitTake: (): Promise<void> => ipcRenderer.invoke('git:take'),
  gitKeepMine: (): Promise<void> => ipcRenderer.invoke('git:keep-mine'),
  gitRestore: (hash: string): Promise<void> => ipcRenderer.invoke('git:restore', hash),

  // Export
  exportNotebook: (format: 'py' | 'html' | 'pdf' | 'md' | 'ipynb', html?: string): Promise<ExportResult | null> =>
    ipcRenderer.invoke('export:run', format, html),
  /** Run the notebook on another machine's Jupyter server. Answers with its name. */
  connectServer: (address: string, join?: string): Promise<string> => ipcRenderer.invoke('kernel:connect', address, join),
  /** The Python kernels that already run there, to join one. */
  serverKernels: (address: string): Promise<{ label: string; kernels: ServerKernel[] }> => ipcRenderer.invoke('kernel:server-kernels', address),
  /** The other machine's packages, files and pip, through the notebook's kernel there. */
  remotePackageMap: (): Promise<PackageMap> => ipcRenderer.invoke('kernel:packages'),
  remotePip: (action: 'install' | 'uninstall', packages: string[]): Promise<{ ok: boolean; output: string }> => ipcRenderer.invoke('kernel:pip', action, packages),
  remoteFiles: (path: string): Promise<RemoteFolder> => ipcRenderer.invoke('kernel:files', path),
  revealExport: (): Promise<void> => ipcRenderer.invoke('export:reveal'),

  // Agent chat
  agentSend: (send: AgentSend): Promise<void> => ipcRenderer.invoke('agent:send', send),
  agentModels: (id: AgentId): Promise<AgentModel[]> => ipcRenderer.invoke('agent:models', id),
  agentCancel: (runId: string): Promise<void> => ipcRenderer.invoke('agent:cancel', runId),
  agentChats: (notebookId: string): Promise<ChatInfo[]> => ipcRenderer.invoke('agent:chats', notebookId),
  agentLoad: (chatId: string): Promise<string | null> => ipcRenderer.invoke('agent:load', chatId),
  agentSave: (chat: ChatSave): Promise<void> => ipcRenderer.invoke('agent:save', chat),
  agentRenameChat: (chatId: string, title: string): Promise<void> => ipcRenderer.invoke('agent:rename-chat', chatId, title),
  agentDeleteChat: (chatId: string): Promise<void> => ipcRenderer.invoke('agent:delete-chat', chatId),
  onAgentEvent: (cb: (event: AgentEvent) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, ev: AgentEvent) => cb(ev)
    ipcRenderer.on('agent:event', handler)
    return () => ipcRenderer.off('agent:event', handler)
  },
  onAgentActivity: (cb: (activity: AgentActivity) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, a: AgentActivity) => cb(a)
    ipcRenderer.on('agent:activity', handler)
    return () => ipcRenderer.off('agent:activity', handler)
  },
  onAgentChange: (cb: (change: AgentChange) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, c: AgentChange) => cb(c)
    ipcRenderer.on('agent:change', handler)
    return () => ipcRenderer.off('agent:change', handler)
  },
  connectCommand: (id: string): Promise<string | null> => ipcRenderer.invoke('cli:connect-command', id),
  connectCli: (id: string): Promise<void> => ipcRenderer.invoke('cli:connect', id),

  // Persistence (SQLite)
  getRecentNotebooks: (): Promise<
    Array<{
      filePath: string
      name: string
      lastOpenedAt: string
      lastKernelPythonPath: string | null
      metadata: Record<string, unknown>
    }>
  > => ipcRenderer.invoke('persistence:recent-notebooks'),
  getPreferences: (): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('persistence:get-preferences'),
  setPreference: (key: string, value: unknown): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('persistence:set-preference', key, value),
  getRecoverySnapshots: (): Promise<
    Array<{
      notebookId: string
      filePath: string | null
      name: string
      payloadJson: string
      updatedAt: string
    }>
  > => ipcRenderer.invoke('persistence:recovery-snapshots'),

  // Vault
  listVault: (): Promise<VaultListing> => ipcRenderer.invoke('vault:list'),
  chooseVault: (): Promise<boolean> => ipcRenderer.invoke('vault:choose-folder'),
  createInVault: (name: string, folder?: string): Promise<NotebookDocument> =>
    ipcRenderer.invoke('vault:create', name, folder),
  renameNotebook: (path: string, name: string): Promise<string> =>
    ipcRenderer.invoke('vault:rename', path, name),
  duplicateNotebook: (path: string): Promise<string> => ipcRenderer.invoke('vault:duplicate', path),
  trashNotebook: (path: string): Promise<void> => ipcRenderer.invoke('vault:trash', path),
  revealNotebook: (path: string): Promise<void> => ipcRenderer.invoke('vault:reveal', path),
  pinNotebook: (path: string, on: boolean): Promise<void> =>
    ipcRenderer.invoke('vault:pin', path, on),
  forgetNotebook: (path: string): Promise<void> => ipcRenderer.invoke('vault:forget', path),
  recoverDraft: (id: string): Promise<void> => ipcRenderer.invoke('vault:recover', id),
  discardDraft: (id: string): Promise<void> => ipcRenderer.invoke('vault:discard-draft', id),

  // Notebook
  getNotebook: (): Promise<NotebookDocument> => ipcRenderer.invoke('notebook:get'),
  newNotebook: (): Promise<NotebookDocument> => ipcRenderer.invoke('notebook:new'),
  openNotebookDialog: (): Promise<NotebookDocument | null> =>
    ipcRenderer.invoke('notebook:open-dialog'),
  openNotebookPath: (filePath: string): Promise<NotebookDocument> =>
    ipcRenderer.invoke('notebook:open-path', filePath),
  saveNotebook: (): Promise<NotebookDocument | null> => ipcRenderer.invoke('notebook:save'),
  saveNotebookAs: (): Promise<NotebookDocument | null> => ipcRenderer.invoke('notebook:save-as'),
  updateTundraMetadata: (
    patch: Partial<TundraNotebookMetadata>
  ): Promise<TundraNotebookMetadata> =>
    ipcRenderer.invoke('notebook:update-tundra-metadata', patch),
  insertCell: (index: number, cellType: CellType, source: string): Promise<NotebookCell> =>
    ipcRenderer.invoke('notebook:insert-cell', index, cellType, source),
  updateCell: (cellId: string, source: string, base?: string): Promise<{ revision: number }> =>
    ipcRenderer.invoke('notebook:update-cell', cellId, source, base),
  updateCellType: (cellId: string, cellType: CellType): Promise<NotebookCell | null> =>
    ipcRenderer.invoke('notebook:update-cell-type', cellId, cellType),
  deleteCell: (cellId: string): Promise<boolean> =>
    ipcRenderer.invoke('notebook:delete-cell', cellId),
  moveCell: (cellId: string, dir: 'up' | 'down'): Promise<boolean> =>
    ipcRenderer.invoke('notebook:move-cell', cellId, dir),
  clearAllOutputs: (): Promise<void> => ipcRenderer.invoke('notebook:clear-outputs'),

  // uv & Environment
  getUvStatus: (): Promise<UvBootstrapStatus> => ipcRenderer.invoke('uv:get-status'),
  bootstrapUv: (): Promise<UvBootstrapStatus> => ipcRenderer.invoke('uv:bootstrap'),
  discoverEnvs: (): Promise<PythonEnvironment[]> => ipcRenderer.invoke('uv:discover-envs'),
  createNotebookEnv: (pythonVersion = '3.12'): Promise<PythonEnvironment> =>
    ipcRenderer.invoke('uv:create-notebook-env', pythonVersion),
  listPackages: (pythonPath: string): Promise<InstalledPackage[]> =>
    ipcRenderer.invoke('uv:list-packages', pythonPath),
  packageMap: (pythonPath: string): Promise<PackageMap> => ipcRenderer.invoke('uv:package-map', pythonPath),
  installPackages: (
    pythonPath: string,
    packages: string[]
  ): Promise<{ ok: boolean; output: string }> =>
    ipcRenderer.invoke('uv:install-packages', pythonPath, packages),
  uninstallPackages: (
    pythonPath: string,
    packages: string[]
  ): Promise<{ ok: boolean; output: string }> =>
    ipcRenderer.invoke('uv:uninstall-packages', pythonPath, packages),
  exportRequirements: (pythonPath: string): Promise<string> =>
    ipcRenderer.invoke('uv:export-requirements', pythonPath),
  syncRequirements: (
    pythonPath: string,
    requirementsText: string
  ): Promise<{ ok: boolean; output: string }> =>
    ipcRenderer.invoke('uv:sync-requirements', pythonPath, requirementsText),
  detectGpu: (): Promise<GpuHardwareInfo> => ipcRenderer.invoke('uv:detect-gpu'),

  // Kernel
  getKernelStatus: (): Promise<{ status: KernelStatus; pythonPath: string | null }> =>
    ipcRenderer.invoke('kernel:get-status'),
  startKernel: (
    pythonPath: string,
    gpuMode?: 'auto' | 'cpu',
    kernelspecName?: string
  ): Promise<void> => ipcRenderer.invoke('kernel:start', pythonPath, gpuMode, kernelspecName),
  runCell: (cellId: string): Promise<CellOutput[]> =>
    ipcRenderer.invoke('kernel:run-cell', cellId),
  runCells: (cellIds: string[]): Promise<void> => ipcRenderer.invoke('kernel:run-cells', cellIds),
  completeCode: (code: string, cursorPos: number): Promise<CompletionResult> =>
    ipcRenderer.invoke('kernel:complete', code, cursorPos),
  variableDetails: (names: string[]): Promise<VariableDetail[]> => ipcRenderer.invoke('kernel:variable-details', names),
  kernelMemory: (): Promise<KernelMemory> => ipcRenderer.invoke('kernel:memory'),
  freeMemory: (): Promise<{ before: KernelMemory; after: KernelMemory }> => ipcRenderer.invoke('kernel:free-memory'),
  versionOutputs: (cellId: string, versionId: string): Promise<CellOutput[] | null> => ipcRenderer.invoke('history:outputs', cellId, versionId),
  inspectVariables: (): Promise<KernelVariableInfo[]> =>
    ipcRenderer.invoke('kernel:inspect-variables'),
  listKernelspecs: (): Promise<KernelspecInfo[]> =>
    ipcRenderer.invoke('kernel:list-kernelspecs'),
  sendInputReply: (sessionId: string, value: string): Promise<void> =>
    ipcRenderer.invoke('kernel:input-reply', sessionId, value),
  interruptKernel: (): Promise<void> => ipcRenderer.invoke('kernel:interrupt'),
  restartKernel: (): Promise<void> => ipcRenderer.invoke('kernel:restart'),
  forceKillKernel: (): Promise<void> => ipcRenderer.invoke('kernel:force-kill'),

  // MCP & CLI
  getMcpStatus: (): Promise<McpServerStatus> => ipcRenderer.invoke('mcp:get-status'),
  discoverClis: (): Promise<DiscoveredCLI[]> => ipcRenderer.invoke('cli:discover'),
  launchCli: (cli: string): Promise<{ launched: boolean }> =>
    ipcRenderer.invoke('cli:launch', cli),
  writePty: (data: string): void => ipcRenderer.send('pty:write', data),
  resizePty: (cols: number, rows: number): void => ipcRenderer.send('pty:resize', cols, rows),
  killPty: (): Promise<void> => ipcRenderer.invoke('pty:kill'),

  // Subscriptions
  onTundraEvent: (cb: (event: TundraEvent) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, ev: TundraEvent) => cb(ev)
    ipcRenderer.on('tundra:event', handler)
    return () => ipcRenderer.off('tundra:event', handler)
  },
  onSessionsUpdated: (cb: (sessions: SessionSummary[]) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, list: SessionSummary[]) => cb(list)
    ipcRenderer.on('sessions:updated', handler)
    return () => ipcRenderer.off('sessions:updated', handler)
  },
  onNotebookUpdated: (cb: (update: DocumentUpdate) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, update: DocumentUpdate) => cb(update)
    ipcRenderer.on('notebook:updated', handler)
    return () => ipcRenderer.off('notebook:updated', handler)
  },
  onUvStatus: (cb: (status: UvBootstrapStatus) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: UvBootstrapStatus) => cb(status)
    ipcRenderer.on('uv:status', handler)
    return () => ipcRenderer.off('uv:status', handler)
  },
  onKernelStatus: (cb: (status: KernelStatus) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: KernelStatus) => cb(status)
    ipcRenderer.on('kernel:status', handler)
    return () => ipcRenderer.off('kernel:status', handler)
  },
  onKernelTelemetry: (cb: (telemetry: SystemTelemetry) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, t: SystemTelemetry) => cb(t)
    ipcRenderer.on('kernel:telemetry', handler)
    return () => ipcRenderer.off('kernel:telemetry', handler)
  },
  onInputRequest: (cb: (req: InputRequestEvent) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, req: InputRequestEvent) => cb(req)
    ipcRenderer.on('kernel:input-request', handler)
    return () => ipcRenderer.off('kernel:input-request', handler)
  },
  onMcpStatus: (cb: (status: McpServerStatus) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: McpServerStatus) => cb(status)
    ipcRenderer.on('mcp:status', handler)
    return () => ipcRenderer.off('mcp:status', handler)
  },
  onPtyData: (cb: (data: string) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: string) => cb(data)
    ipcRenderer.on('pty:data', handler)
    return () => ipcRenderer.off('pty:data', handler)
  },
  onPtyExit: (cb: (code: number) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, code: number) => cb(code)
    ipcRenderer.on('pty:exit', handler)
    return () => ipcRenderer.off('pty:exit', handler)
  }
}

contextBridge.exposeInMainWorld('tundra', tundraApi)
