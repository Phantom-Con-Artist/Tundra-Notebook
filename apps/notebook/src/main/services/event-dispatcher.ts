import type { RunMemory } from '@shared/memory'
import { EventEmitter } from 'events'
import type { BridgeEvent, TundraEvent } from '@shared/contracts/events'
import type { CellOutput, KernelStatus, SystemTelemetry } from '@shared/types'

function runMemory(v: unknown): RunMemory | undefined {
  if (!v || typeof v !== 'object') return undefined
  const { ram, vram } = v as Record<string, unknown>
  return { ...(typeof ram === 'number' ? { ram } : {}), ...(typeof vram === 'number' ? { vram } : {}) }
}

export class EventDispatcher extends EventEmitter {
  dispatchBridgeEvent(frame: BridgeEvent): TundraEvent | null {
    const sessionId = frame.sessionId
    if (!sessionId) return null

    const data = frame.data || {}
    const timestamp = Date.now()
    let event: TundraEvent | null = null

    switch (frame.event) {
      case 'execution_started':
        event = {
          type: 'execution_started',
          sessionId,
          cellId: String(data.cellId ?? ''),
          executionId: String(data.executionId ?? ''),
          timestamp
        }
        break

      case 'execution_input':
        event = {
          type: 'execution_input',
          sessionId,
          cellId: String(data.cellId ?? ''),
          executionCount: Number(data.executionCount ?? 0),
          timestamp
        }
        break

      case 'execution_stream':
        event = {
          type: 'execution_stream',
          sessionId,
          cellId: String(data.cellId ?? ''),
          name: data.name === 'stderr' ? 'stderr' : 'stdout',
          text: String(data.text ?? ''),
          timestamp
        }
        break

      case 'execution_output':
        event = {
          type: 'execution_output',
          sessionId,
          cellId: String(data.cellId ?? ''),
          output: data.output as CellOutput,
          timestamp
        }
        break

      case 'execution_display_data':
        event = {
          type: 'execution_display_data',
          sessionId,
          cellId: String(data.cellId ?? ''),
          output: data.output as CellOutput,
          displayId: typeof data.displayId === 'string' ? data.displayId : undefined,
          timestamp
        }
        break

      case 'execution_update_display_data':
        event = {
          type: 'execution_update_display_data',
          sessionId,
          cellId: typeof data.cellId === 'string' ? data.cellId : null,
          displayId: String(data.displayId ?? ''),
          data: (data.data as Record<string, unknown>) ?? {},
          metadata: (data.metadata as Record<string, unknown>) ?? undefined,
          timestamp
        }
        break

      case 'execution_clear_output':
        event = {
          type: 'execution_clear_output',
          sessionId,
          cellId: String(data.cellId ?? ''),
          wait: Boolean(data.wait),
          timestamp
        }
        break

      case 'execution_error':
        event = {
          type: 'execution_error',
          sessionId,
          cellId: String(data.cellId ?? ''),
          ename: String(data.ename ?? 'Error'),
          evalue: String(data.evalue ?? ''),
          traceback: Array.isArray(data.traceback) ? (data.traceback as string[]) : [],
          timestamp
        }
        break

      case 'execution_completed':
        event = {
          type: 'execution_completed',
          sessionId,
          cellId: String(data.cellId ?? ''),
          executionId: String(data.executionId ?? ''),
          status:
            data.status === 'error' || data.status === 'abort' ? data.status : 'ok',
          durationMs: typeof data.durationMs === 'number' ? data.durationMs : undefined,
          memory: runMemory(data.memory),
          timestamp
        }
        break

      case 'kernel_status_changed':
        event = {
          type: 'kernel_status_changed',
          sessionId,
          status: (data.status as KernelStatus) ?? 'idle',
          pid: typeof data.pid === 'number' ? data.pid : undefined,
          timestamp
        }
        break

      case 'kernel_restarted':
        event = {
          type: 'kernel_restarted',
          sessionId,
          timestamp
        }
        break

      case 'kernel_state': {
        const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
        event = {
          type: 'kernel_state',
          sessionId,
          cellId: String(data.cellId ?? ''),
          executionId: String(data.executionId ?? ''),
          written: names(data.written),
          deleted: names(data.deleted),
          failed: Boolean(data.failed),
          timestamp
        }
        break
      }

      case 'kernel_watch':
        event = { type: 'kernel_watch', sessionId, watching: Boolean(data.watching), timestamp }
        break

      case 'kernel_died':
        event = {
          type: 'kernel_died',
          sessionId,
          reason: String(data.reason ?? 'Kernel died'),
          timestamp
        }
        break

      case 'kernel_telemetry':
        event = {
          type: 'kernel_telemetry',
          sessionId,
          telemetry: data as unknown as SystemTelemetry,
          timestamp
        }
        break

      case 'kernel_input_request':
        event = {
          type: 'kernel_input_request',
          sessionId,
          request: {
            cellId: typeof data.cellId === 'string' ? data.cellId : null,
            prompt: String(data.prompt ?? ''),
            password: Boolean(data.password)
          },
          timestamp
        }
        break

      default:
        return null
    }

    if (event) {
      this.emit('event', event)
    }
    return event
  }

  emitSynthetic(event: TundraEvent): void {
    this.emit('event', event)
  }
}
