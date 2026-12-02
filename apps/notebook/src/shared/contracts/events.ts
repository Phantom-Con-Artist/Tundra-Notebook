import type { RunMemory } from '../memory'
import { z } from 'zod'
import type {
  CellOutput,
  InputRequestEvent,
  KernelStatus,
  SystemTelemetry
} from '../types'

export const BRIDGE_PROTOCOL_VERSION = '1.0' as const

export interface BridgeRequest {
  protocolVersion: typeof BRIDGE_PROTOCOL_VERSION
  requestId: string
  sessionId?: string
  method: string
  params?: Record<string, unknown>
}

export const BridgeResponseSchema = z.object({
  protocolVersion: z.literal(BRIDGE_PROTOCOL_VERSION),
  kind: z.literal('response'),
  requestId: z.string(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().optional()
})

export const BridgeEventSchema = z.object({
  protocolVersion: z.literal(BRIDGE_PROTOCOL_VERSION),
  kind: z.literal('event'),
  sessionId: z.string().optional(),
  event: z.string(),
  data: z.record(z.unknown()).default({})
})

export type BridgeResponse = z.infer<typeof BridgeResponseSchema>
export type BridgeEvent = z.infer<typeof BridgeEventSchema>

export type TundraEvent =
  | {
      type: 'execution_started'
      sessionId: string
      cellId: string
      executionId: string
      timestamp: number
    }
  | {
      type: 'execution_input'
      sessionId: string
      cellId: string
      executionCount: number
      timestamp: number
    }
  | {
      type: 'execution_stream'
      sessionId: string
      cellId: string
      name: 'stdout' | 'stderr'
      text: string
      timestamp: number
    }
  | {
      type: 'execution_output'
      sessionId: string
      cellId: string
      output: CellOutput
      timestamp: number
    }
  | {
      type: 'execution_display_data'
      sessionId: string
      cellId: string
      output: CellOutput
      displayId?: string
      timestamp: number
    }
  | {
      type: 'execution_update_display_data'
      sessionId: string
      cellId: string | null
      displayId: string
      data: Record<string, unknown>
      metadata?: Record<string, unknown>
      timestamp: number
    }
  | {
      type: 'execution_clear_output'
      sessionId: string
      cellId: string
      wait: boolean
      timestamp: number
    }
  | {
      type: 'execution_error'
      sessionId: string
      cellId: string
      ename: string
      evalue: string
      traceback: string[]
      timestamp: number
    }
  | {
      type: 'execution_completed'
      sessionId: string
      cellId: string
      executionId: string
      status: 'ok' | 'error' | 'abort'
      durationMs?: number
      memory?: RunMemory
      timestamp: number
    }
  | {
      type: 'kernel_status_changed'
      sessionId: string
      status: KernelStatus
      pid?: number | null
      timestamp: number
    }
  | {
      type: 'kernel_restarted'
      sessionId: string
      timestamp: number
    }
  | {
      /** What one run wrote and deleted, as the kernel itself saw it. */
      type: 'kernel_state'
      sessionId: string
      cellId: string
      executionId: string
      written: string[]
      deleted: string[]
      failed: boolean
      timestamp: number
    }
  | {
      /** Whether the kernel reports what runs write. */
      type: 'kernel_watch'
      sessionId: string
      watching: boolean
      timestamp: number
    }
  | {
      type: 'kernel_died'
      sessionId: string
      reason: string
      timestamp: number
    }
  | {
      type: 'kernel_telemetry'
      sessionId: string
      telemetry: SystemTelemetry
      timestamp: number
    }
  | {
      type: 'kernel_input_request'
      sessionId: string
      request: InputRequestEvent
      timestamp: number
    }
