import { z } from 'zod'
import { CellTypeSchema, TundraNotebookMetadataSchema } from './nbformat'
import { MODEL_ID } from '../agent'

export const ServerAddressSchema = z.string().min(1).max(8000)
/** A kernel's id goes into the server's address, so it is only a name. */
export const KernelIdSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/)
export const RemotePathSchema = z.string().max(4096)
export const PipActionSchema = z.enum(['install', 'uninstall'])
export const FilePathSchema = z.string().min(1).max(4096)
export const CellIdSchema = z.string().min(1).max(128)
export const CellIdListSchema = z.array(CellIdSchema).max(10_000)
export const SessionIdSchema = z.string().min(1).max(128)
/** A leading dash would be read by uv as an option. */
export const PackageSchema = z.string().min(1).max(256).regex(/^\s*[^\s-]/, 'Not a package name')
export const PackageListSchema = z.array(PackageSchema).min(1).max(100)
export const PythonVersionSchema = z.string().regex(/^\d+\.\d+(\.\d+)?$/, 'Invalid Python version format')

export const VaultCreateArgsSchema = z.object({
  name: z.string().min(1).max(200),
  folder: z.string().max(4096).default('')
})
export const VaultRenameArgsSchema = z.object({
  path: FilePathSchema,
  name: z.string().min(1).max(200)
})

export const InsertCellArgsSchema = z.object({
  index: z.number().int().min(0),
  cellType: CellTypeSchema,
  source: z.string()
})

export const UpdateCellArgsSchema = z.object({
  cellId: CellIdSchema,
  source: z.string(),
  /** The text the editor changed, so an edit made meanwhile (by an agent) is kept */
  base: z.string().optional()
})

export const UpdateCellTypeArgsSchema = z.object({
  cellId: CellIdSchema,
  cellType: CellTypeSchema
})

export const MoveCellArgsSchema = z.object({
  cellId: CellIdSchema,
  direction: z.enum(['up', 'down'])
})

export const StartKernelArgsSchema = z.object({
  pythonPath: FilePathSchema,
  gpuMode: z.enum(['auto', 'cpu']).default('auto'),
  kernelspecName: z.string().min(1).max(128).optional()
})

export const CompleteCodeArgsSchema = z.object({
  code: z.string(),
  cursorPos: z.number().int().min(0)
})

export const InputReplyArgsSchema = z.object({
  sessionId: SessionIdSchema,
  value: z.string().max(1_000_000)
})

export const InstallPackagesArgsSchema = z.object({
  pythonPath: FilePathSchema,
  packages: PackageListSchema
})

export const SyncRequirementsArgsSchema = z.object({
  pythonPath: FilePathSchema,
  requirementsText: z.string().max(1_000_000)
})

export const CreateNotebookEnvArgsSchema = z.object({
  pythonVersion: PythonVersionSchema.default('3.12')
})

export const UpdateTundraMetadataPatchSchema = TundraNotebookMetadataSchema.deepPartial()

export const PtyResizeArgsSchema = z.object({
  cols: z.number().int().min(1).max(1000),
  rows: z.number().int().min(1).max(500)
})

/** Only a name: which program that means is looked up by the app. */
export const LaunchCliSchema = z.string().regex(/^[a-z]{1,32}$/)

/** Only what the interface owns. The vault path and pins change through their own calls. */
export const PreferenceKeySchema = z.enum(['theme'])
export const PreferenceValueSchema = z.enum(['system', 'light', 'dark'])

export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new Error(`Invalid IPC payload for ${label}: ${result.error.message}`)
  }
  return result.data
}

const VersionIdSchema = z.string().regex(/^(run|checkpoint):[\w-]{1,64}$/)
export const CellVersionArgsSchema = z.object({ cellId: CellIdSchema, versionId: VersionIdSchema })
export const CommitHashSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/)
export const CommitMessageSchema = z.string().trim().min(1).max(4000)
export const VariableNamesSchema = z.array(z.string().min(1).max(200)).min(1).max(20)
export const BranchNameSchema = z.string().min(1).max(200)
export const FingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/)
const MergeChoicesSchema = z.record(
  z.string().max(64),
  z.union([z.object({ pick: z.enum(['ours', 'theirs', 'both']) }), z.object({ pick: z.literal('text'), text: z.string().max(1_000_000) })])
)
export const MergeArgsSchema = z.object({ name: BranchNameSchema, choices: z.record(z.string().max(4096), MergeChoicesSchema) })
export const MergeFinishSchema = MergeArgsSchema.extend({ head: CommitHashSchema, other: CommitHashSchema })
export const BringBackSchema = z.object({ hash: CommitHashSchema, choices: MergeChoicesSchema })
export const AsideMessageSchema = z.string().max(200)
export const ExportFormatSchema = z.enum(['py', 'html', 'pdf', 'md', 'ipynb'])
export const ExportHtmlSchema = z.string().max(256 * 1024 * 1024)
export const CliIdSchema = z.string().regex(/^[a-z]{1,32}$/)
export const RunIdSchema = z.string().regex(/^[\w-]{1,64}$/)
export const AgentIdSchema = z.enum(['antigravity', 'claude', 'codex', 'muse', 'opencode', 'grok'])
export const AgentSendSchema = z.object({
  runId: RunIdSchema,
  agentId: AgentIdSchema,
  model: z.string().regex(MODEL_ID).nullable(),
  mode: z.enum(['ask', 'edit']),
  prompt: z.string().max(50_000),
  opening: z.boolean(),
  history: z
    .array(z.object({ prompt: z.string().max(50_000), answer: z.string().max(200_000), agentId: AgentIdSchema }))
    .max(40),
  cellId: CellIdSchema.nullable(),
  /** The agent's own session to carry on, so it keeps its context. Goes to a command line: never an option. */
  resume: z.string().regex(/^[A-Za-z0-9][\w.:-]{0,127}$/).nullable().optional()
})
export const ChatIdSchema = z.string().regex(/^[\w-]{1,64}$/)
export const ChatTitleSchema = z.string().trim().min(1).max(200)
export const ChatSaveSchema = z.object({
  chatId: ChatIdSchema,
  notebookId: CellIdSchema,
  title: ChatTitleSchema,
  agentId: AgentIdSchema,
  turns: z.number().int().min(1).max(1000),
  thread: z.string().max(4_000_000)
})
