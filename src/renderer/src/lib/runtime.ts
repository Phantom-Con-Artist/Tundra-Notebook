import type { Sample } from '@renderer/stores/runtime-store'
import { memory } from './format'

export interface Measure {
  id: 'cpu' | 'ram' | 'gpu' | 'vram'
  name: string
  value: (s: Sample) => number
  say: (v: number) => string
  /** The top of the scale: what the machine has, or a round number above what was used. */
  top: (samples: Sample[]) => number
  about: (s: Sample) => string
}

/** A round number just above, so the line uses the plot and the axis reads easily. */
export function roundUp(v: number): number {
  if (v <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v) ?? 10 * p
}

const most = (samples: Sample[], f: (s: Sample) => number): number => samples.reduce((m, s) => Math.max(m, f(s)), 0)
const percent = (v: number): string => `${Math.round(v)}%`

export const CPU: Measure = {
  id: 'cpu',
  name: 'CPU',
  value: (s) => s.cpuPercent,
  say: percent,
  // One core is the natural scale until more than one is in use
  top: (samples) => Math.max(100, roundUp(most(samples, (s) => s.cpuPercent))),
  about: (s) => `100% is one core of ${s.cpuCount ?? '?'}`
}
export const RAM: Measure = {
  id: 'ram',
  name: 'RAM',
  value: (s) => s.ramMb,
  say: memory,
  top: (samples) => Math.max(64, roundUp(most(samples, (s) => s.ramMb) * 1.05)),
  about: (s) => (s.ramTotalMb ? `${((s.ramMb / s.ramTotalMb) * 100).toFixed(1)}% of ${memory(s.ramTotalMb)} in this machine` : '')
}
export const GPU: Measure = {
  id: 'gpu',
  name: 'GPU',
  value: (s) => s.gpuUtilPercent ?? 0,
  say: percent,
  top: () => 100,
  about: (s) => s.gpuName ?? ''
}
export const VRAM: Measure = {
  id: 'vram',
  name: 'GPU memory',
  value: (s) => s.vramUsedMb ?? 0,
  say: memory,
  top: (samples) => Math.max(64, roundUp(most(samples, (s) => s.vramUsedMb ?? 0) * 1.05)),
  about: (s) => (s.vramTotalMb ? `${memory(s.vramTotalMb)} on this GPU` : '')
}

/** A GPU is drawn only when the machine has one. */
export const measuresFor = (last: Sample | undefined): Measure[] => (last?.gpuName ? [CPU, RAM, GPU, VRAM] : [CPU, RAM])
export const compactFor = (last: Sample | undefined): Measure[] => (last?.gpuName ? [CPU, RAM, GPU] : [CPU, RAM])

/** Points in a box: newest at the right edge, the same time always at the same place. */
export function points(samples: Sample[], m: Measure, width: number, height: number, span: number, now: number): Array<[number, number]> {
  const top = m.top(samples)
  return samples
    .filter((s) => now - s.at <= span)
    .map((s) => [width - ((now - s.at) / span) * width, height - (Math.min(m.value(s), top) / top) * height])
}

export const line = (p: Array<[number, number]>): string => p.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')
export const area = (p: Array<[number, number]>, height: number): string =>
  p.length ? `${line(p)}L${p.at(-1)![0].toFixed(1)} ${height}L${p[0][0].toFixed(1)} ${height}Z` : ''
