import { create } from 'zustand'
import type { SystemTelemetry } from '@shared/types'

export interface Sample extends SystemTelemetry {
  at: number
}

/** Three minutes at one reading a second. */
export const KEEP_MS = 180_000

/** What each notebook's own processes used, lately. */
export const useRuntimeStore = create<{ samples: Record<string, Sample[]> }>(() => ({ samples: {} }))

export function recordRuntime(sessionId: string, t: SystemTelemetry): void {
  const at = Date.now()
  useRuntimeStore.setState((s) => ({
    samples: { ...s.samples, [sessionId]: [...(s.samples[sessionId] ?? []).filter((x) => at - x.at < KEEP_MS), { ...t, at }] }
  }))
}

export function clearRuntime(sessionId: string): void {
  useRuntimeStore.setState(({ samples: { [sessionId]: _, ...rest } }) => ({ samples: rest }))
}
