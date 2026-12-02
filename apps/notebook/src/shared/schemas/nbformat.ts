import { z } from 'zod'

export const CellTypeSchema = z.enum(['code', 'markdown', 'raw'])

export const MultilineStringSchema = z.union([z.string(), z.array(z.string())])

export const StreamOutputSchema = z
  .object({
    output_type: z.literal('stream'),
    name: z.enum(['stdout', 'stderr']),
    text: MultilineStringSchema
  })
  .passthrough()

export const DisplayDataOutputSchema = z
  .object({
    output_type: z.enum(['display_data', 'execute_result']),
    data: z.record(z.unknown()).default({}),
    metadata: z.record(z.unknown()).optional(),
    execution_count: z.number().int().nullable().optional()
  })
  .passthrough()

export const ErrorOutputSchema = z
  .object({
    output_type: z.literal('error'),
    ename: z.string(),
    evalue: z.string(),
    traceback: z.array(z.string()).default([])
  })
  .passthrough()

export const CellOutputSchema = z.union([
  StreamOutputSchema,
  DisplayDataOutputSchema,
  ErrorOutputSchema
])

export const TundraCellMetadataSchema = z
  .object({
    lastRunAt: z.string().optional(),
    durationMs: z.number().nonnegative().optional(),
    lastEditedBy: z.string().optional(),
    pinned: z.boolean().optional(),
    memory: z.object({ ram: z.number().optional(), vram: z.number().optional() }).optional().catch(undefined),
    run: z.object({ codeHash: z.string(), ranAt: z.string() }).optional().catch(undefined),
    aiNote: z.string().optional()
  })
  .passthrough()

export const NbformatCellSchema = z
  .object({
    id: z.string().min(1).optional(),
    cell_type: CellTypeSchema,
    source: MultilineStringSchema.default(''),
    metadata: z
      .object({
        tundra: TundraCellMetadataSchema.optional()
      })
      .passthrough()
      .default({}),
    execution_count: z.number().int().nullable().optional(),
    outputs: z.array(CellOutputSchema).optional()
  })
  .passthrough()

export const TundraPackageRecordSchema = z.object({
  name: z.string().min(1),
  version: z.string().optional(),
  installedAt: z.string()
})

export const TundraNotebookMetadataSchema = z
  .object({
    schemaVersion: z.literal('1.0').default('1.0'),
    app: z.literal('tundra-notebook').default('tundra-notebook'),
    notebookId: z.string().optional().catch(undefined),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    environment: z
      .object({
        pythonPath: z.string().optional(),
        envKind: z
          .enum(['tundra-uv', 'tundra-notebook-uv', 'venv', 'conda', 'uv', 'system'])
          .optional(),
        pythonVersion: z.string().optional(),
        managedEnvDir: z.string().optional(),
        gpuMode: z.enum(['auto', 'cpu']).default('auto'),
        cudaVisibleDevices: z.string().optional(),
        packages: z.array(TundraPackageRecordSchema).default([])
      })
      .default({ gpuMode: 'auto', packages: [] }),
    kernel: z
      .object({
        lastStatus: z
          .enum([
            'disconnected',
            'starting',
            'idle',
            'busy',
            'restarting',
            'interrupting',
            'dead',
            'error'
          ])
          .optional(),
        lastRunAt: z.string().optional(),
        lastExecutionDurationMs: z.number().nonnegative().optional(),
        kernelspecName: z.string().optional()
      })
      .default({}),
    ai: z
      .object({
        lastHookedCli: z.string().optional(),
        autoSaveOnMcpEdit: z.boolean().default(false)
      })
      .default({ autoSaveOnMcpEdit: false })
  })
  .passthrough()

export const NbformatV4Schema = z
  .object({
    // Required, so that other JSON files are never opened and then overwritten
    nbformat: z.number().int().min(4).max(4),
    nbformat_minor: z.number().int().min(0).default(5),
    metadata: z
      .object({
        tundra: TundraNotebookMetadataSchema.optional()
      })
      .passthrough()
      .default({}),
    cells: z.array(NbformatCellSchema)
  })
  .passthrough()

export type ValidatedNbformatV4 = z.infer<typeof NbformatV4Schema>
