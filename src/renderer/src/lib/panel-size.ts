export type PanelName = 'left' | 'right' | 'places' | 'preview'

const KEY = 'tundra-panel-sizes'
const LIMITS: Record<PanelName, [number, number]> = { left: [220, 720], right: [300, 960], places: [160, 420], preview: [240, 720] }
/** The part between the panels stays usable. */
const KEEP_FREE = 360

function read(): Partial<Record<PanelName, number>> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(Object.entries(saved).filter(([k, v]) => k in LIMITS && typeof v === 'number' && Number.isFinite(v)))
  } catch {
    return {}
  }
}

export function limits(name: PanelName, others = 0): [number, number] {
  const [min, max] = LIMITS[name]
  return [min, Math.max(min, Math.min(max, window.innerWidth - others - KEEP_FREE))]
}

export function clampSize(name: PanelName, px: number, others = 0): number {
  const [min, max] = limits(name, others)
  return Math.round(Math.min(max, Math.max(min, px)))
}

export function setSize(name: PanelName, px: number | null): void {
  const sizes = read()
  if (px === null) delete sizes[name]
  else sizes[name] = px
  show(name, px)
  try {
    localStorage.setItem(KEY, JSON.stringify(sizes))
  } catch {
    // The size still holds until the window closes
  }
}

/** While dragging: seen at once, saved at the end. */
export function show(name: PanelName, px: number | null): void {
  if (px === null) document.documentElement.style.removeProperty(`--w-${name}`)
  else document.documentElement.style.setProperty(`--w-${name}`, `${px}px`)
}

export function restoreSizes(): void {
  for (const [name, px] of Object.entries(read())) show(name as PanelName, Math.min(LIMITS[name as PanelName][1], Math.max(LIMITS[name as PanelName][0], px!)))
}
