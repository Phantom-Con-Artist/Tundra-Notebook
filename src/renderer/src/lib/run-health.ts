import type { Sample } from '@renderer/stores/runtime-store'
import { duration, memory } from './format'

export type Level = 'ok' | 'warn' | 'critical'

export interface Health {
  level: Level
  /** Short, for the margin. Empty when there is nothing to say. */
  word: string
  /** One or two plain sentences, for the cell. */
  text: string
}

export interface RunFacts {
  now: number
  startedAt: number
  /** How long the last run took, if known. */
  lastMs?: number
  /** Readings of this notebook's own processes, oldest first. */
  samples: Sample[]
  waitingForInput?: boolean
}

const LONG_MS = 30_000
const VERY_LONG_MS = 10 * 60_000
/** Shares of the machine's memory. */
const WARN_USED = 0.5
const CRITICAL_USED = 0.75
const WARN_FREE = 0.15
const CRITICAL_FREE = 0.07
const GPU_WARN = 0.85
const GPU_CRITICAL = 0.95
const TREND_MS = 12_000
const SOON_MS = 60_000
const STALE_MS = 6_000

/** MB a second, over the last few readings. Zero when it is not steadily growing. */
export function growth(samples: Sample[]): number {
  const last = samples.at(-1)
  if (!last) return 0
  const near = samples.filter((s) => last.at - s.at <= TREND_MS)
  const first = near[0]
  const seconds = (last.at - first.at) / 1000
  if (near.length < 4 || seconds < 3) return 0
  const middle = near[Math.floor(near.length / 2)]
  // One jump is not a trend: both halves must grow
  if (middle.ramMb - first.ramMb < 1 || last.ramMb - middle.ramMb < 1) return 0
  return Math.max(0, (last.ramMb - first.ramMb) / seconds)
}

function memoryHealth(f: RunFacts): Health | null {
  const last = f.samples.at(-1)
  // Old readings say nothing about now
  if (!last || f.now - last.at > STALE_MS || !last.ramTotalMb) return null
  const total = last.ramTotalMb
  const free = last.ramFreeMb ?? total
  const used = last.ramMb / total
  const mine = `It uses ${memory(last.ramMb)}, ${Math.round(used * 100)}% of this machine`
  const rate = growth(f.samples)
  const seconds = rate > 0 ? free / rate : Infinity
  // A small notebook on a full machine is not the one to blame
  const matters = used >= 0.2
  const soon = rate >= 20 && matters && seconds * 1000 <= SOON_MS
  if (used >= CRITICAL_USED || (free / total <= CRITICAL_FREE && matters) || soon) {
    const when = soon ? ` At this rate memory runs out in about ${Math.max(1, Math.round(seconds))} s.` : ''
    return { level: 'critical', word: 'MEMORY', text: `${mine}, and ${memory(free)} is left.${when} The kernel may be stopped and its variables lost.` }
  }
  const gpu = last.vramTotalMb ? (last.vramUsedMb ?? 0) / last.vramTotalMb : 0
  const onGpu: Health = { level: gpu >= GPU_CRITICAL ? 'critical' : 'warn', word: 'GPU FULL', text: `It uses ${memory(last.vramUsedMb ?? 0)} of ${memory(last.vramTotalMb ?? 0)} on the GPU.` }
  if (onGpu.level === 'critical') return onGpu
  if (used >= WARN_USED || (free / total <= WARN_FREE && matters)) {
    return { level: 'warn', word: 'MEMORY', text: `${mine}. ${memory(free)} is left.` }
  }
  if (gpu >= GPU_WARN) return onGpu
  return null
}

function timeHealth(f: RunFacts): Health | null {
  const ran = f.now - f.startedAt
  const usual = f.lastMs ?? 0
  const limit = Math.max(LONG_MS, usual * 3)
  if (ran >= VERY_LONG_MS && ran >= usual * 1.5) return { level: 'warn', word: 'LONG RUN', text: `Running for ${duration(ran)}.${usual ? ` Last time it took ${duration(usual)}.` : ''}` }
  if (ran < limit || !usual) return null
  return { level: 'warn', word: 'LONG RUN', text: `Running for ${duration(ran)}. Last time it took ${duration(usual)}.` }
}

/** Memory first: it can take the kernel with it. Waiting for the person is never a problem of the code. */
export function runHealth(f: RunFacts): Health {
  if (f.waitingForInput) return { level: 'warn', word: 'INPUT', text: 'Waiting for you to answer below.' }
  return memoryHealth(f) ?? timeHealth(f) ?? { level: 'ok', word: '', text: '' }
}

/** Was the kernel close to the limit when it stopped? */
export function diedOfMemory(samples: Sample[]): string {
  const last = samples.at(-1)
  if (!last?.ramTotalMb) return ''
  const peak = samples.reduce((m, s) => Math.max(m, s.ramMb), 0)
  const tight = peak / last.ramTotalMb >= WARN_USED || (last.ramFreeMb !== undefined && last.ramFreeMb / last.ramTotalMb <= WARN_FREE && peak / last.ramTotalMb >= 0.2)
  return tight ? ` It was using ${memory(peak)}, so the machine may have run out of memory.` : ''
}
