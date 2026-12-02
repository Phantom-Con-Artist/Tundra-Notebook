/** Bytes a run added or gave back; measured by the kernel itself, so it works on any machine. */
export interface RunMemory {
  ram?: number
  /** What PyTorch holds. */
  vram?: number
}

export interface KernelMemory {
  ram: number | null
  vram: number | null
  devices: Array<{ name: string; free: number; total: number; allocated: number; reserved: number }>
}

/** What a kernel says about one value. */
export interface VariableDetail {
  name: string
  type: string
  facts: Array<[string, string]>
  columns?: Array<{ name: string; type: string; missing?: number; missingPercent?: number; min?: string; low?: string; median?: string; high?: string; max?: string }>
  warnings: string[]
  notes: string[]
}

const MB = 1024 * 1024
/** Less than this is noise. */
const RAM_FLOOR = 50 * MB
const VRAM_FLOOR = 10 * MB

export const bytes = (n: number): string => (Math.abs(n) >= 1024 * MB ? `${(n / (1024 * MB)).toFixed(1)} GB` : `${Math.round(n / MB)} MB`)
const signed = (n: number): string => `${n < 0 ? '−' : '+'}${bytes(Math.abs(n))}`

export function say(m: RunMemory | undefined): string {
  const out: string[] = []
  if (m?.vram !== undefined && Math.abs(m.vram) >= VRAM_FLOOR) out.push(`${signed(m.vram)} VRAM`)
  if (m?.ram !== undefined && Math.abs(m.ram) >= RAM_FLOOR) out.push(`${signed(m.ram)} RAM`)
  return out.join(', ')
}
