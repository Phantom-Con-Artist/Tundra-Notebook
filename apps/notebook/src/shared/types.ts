import type { RunMemory } from './memory'
export type CellType = 'code' | 'markdown' | 'raw'

export interface StreamOutput {
  output_type: 'stream'
  name: 'stdout' | 'stderr'
  text: string | string[]
}

export interface DisplayDataOutput {
  output_type: 'display_data' | 'execute_result'
  data: Record<string, string | string[] | Record<string, unknown>>
  metadata?: Record<string, unknown>
  execution_count?: number | null
}

export interface ErrorOutput {
  output_type: 'error'
  ename: string
  evalue: string
  traceback: string[]
}

export type CellOutput = StreamOutput | DisplayDataOutput | ErrorOutput

export interface TundraCellMetadata {
  lastRunAt?: string
  durationMs?: number
  lastEditedBy?: string
  pinned?: boolean
  run?: { codeHash: string; ranAt: string }
  /** What the last run added. */
  memory?: RunMemory
  aiNote?: string
}

export interface NotebookCellMetadata extends Record<string, unknown> {
  tundra?: TundraCellMetadata
}

export interface NotebookCell {
  id: string
  cell_type: CellType
  source: string
  metadata: NotebookCellMetadata
  execution_count: number | null
  outputs: CellOutput[]
  isRunning?: boolean
  /** Fields from the file this app does not use, such as attachments. Kept on save. */
  extra?: Record<string, unknown>
}

export interface TundraPackageRecord {
  name: string
  version?: string
  installedAt: string
}

export interface TundraNotebookMetadata {
  schemaVersion: '1.0'
  app: 'tundra-notebook'
  notebookId?: string
  createdAt: string
  updatedAt: string
  environment: {
    pythonPath?: string
    envKind?: PythonEnvironment['kind']
    pythonVersion?: string
    managedEnvDir?: string
    gpuMode: 'auto' | 'cpu'
    cudaVisibleDevices?: string
    packages: TundraPackageRecord[]
  }
  kernel: {
    lastStatus?: KernelStatus
    lastRunAt?: string
    lastExecutionDurationMs?: number
    kernelspecName?: string
  }
  ai: {
    lastHookedCli?: string
    autoSaveOnMcpEdit: boolean
  }
}

export interface NotebookMetadata extends Record<string, unknown> {
  tundra?: TundraNotebookMetadata
}

export interface NotebookDocument {
  /** Grows with every change while open; never saved. */
  revision?: number
  id: string
  filePath: string | null
  name: string
  dirty: boolean
  nbformat: number
  nbformat_minor: number
  metadata: NotebookMetadata
  cells: NotebookCell[]
  extra?: Record<string, unknown>
}

export type KernelStatus =
  | 'disconnected'
  | 'starting'
  | 'idle'
  | 'busy'
  | 'restarting'
  | 'interrupting'
  | 'dead'
  | 'error'

export interface SessionSummary {
  sessionId: string
  notebookId: string
  name: string
  filePath: string | null
  dirty: boolean
  kernelStatus: KernelStatus
  pythonPath: string | null
  remote: string | null
  /** The kernel there is one that already ran, and stays when the notebook leaves it. */
  joined: boolean
  queuedCount: number
  kernelPid: number | null
  isActive: boolean
}

export interface PythonEnvironment {
  id: string
  name: string
  pythonPath: string
  kind: 'tundra-uv' | 'tundra-notebook-uv' | 'venv' | 'conda' | 'uv' | 'system'
  version?: string
  hasIpykernel: boolean
}

export interface PackageFacts {
  name: string
  version: string
  summary: string
  /** Names it can be imported by. */
  modules: string[]
  /** Other packages it needs, in lower case with dashes. */
  needs: string[]
}

/** What is installed, seen from what this notebook imports. */
export interface PackageMap {
  packages: PackageFacts[]
  /** Imports that are files beside the notebook. */
  local: string[]
  /** Imports nothing here provides. */
  missing: string[]
}

export interface InstalledPackage {
  name: string
  version: string
}

export interface GpuHardwareInfo {
  vendor: 'nvidia' | 'amd' | 'apple' | 'none'
  devices: Array<{
    index: number
    name: string
    vramTotalMb?: number
  }>
}

export interface KernelVariableInfo {
  name: string
  type: string
  shape?: string
  preview: string
}

export interface CompletionResult {
  matches: string[]
  cursorStart: number
  cursorEnd: number
}

export interface KernelspecInfo {
  name: string
  displayName: string
  language: string
  resourceDir: string
}

export interface InputRequestEvent {
  cellId: string | null
  prompt: string
  password: boolean
}

export interface SystemTelemetry {
  kernelPid: number | null
  /** 100 is one core. This kernel and the processes it started, never the machine. */
  cpuPercent: number
  cpuCount?: number
  ramMb: number
  ramTotalMb?: number
  /** Memory the whole machine has left. */
  ramFreeMb?: number
  processes?: number
  gpuName?: string
  gpuUtilPercent?: number
  vramUsedMb?: number
  vramTotalMb?: number
}

export interface DiscoveredCLI {
  id: string
  name: string
  command: string
  path: string
  version: string
  iconSlug: string
  description: string
  mcpHookStyle: 'claude' | 'codex' | 'gemini' | 'opencode' | 'generic'
  available: boolean
  /** It can reach the notebook now. */
  connected: boolean
  /** It learns about servers only through its own settings. */
  needsConnect: boolean
}

export interface McpServerStatus {
  running: boolean
  url: string | null
  port: number | null
  connectedClients: number
  lastToolCall?: {
    tool: string
    timestamp: number
  }
}

export interface UvBootstrapStatus {
  ready: boolean
  uvPath: string | null
  uvVersion?: string
  stage: 'checking' | 'downloading-uv' | 'creating-env' | 'ready' | 'error'
  message: string
}
