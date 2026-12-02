import type { DisciplineSnapshot } from './discipline'
import type { NotebookDocument } from './types'

export type ShotPart = 'both' | 'input' | 'output'
export type ShotTheme = 'system' | 'light' | 'dark'

/** What the picture window is given to draw. */
export interface ShotData {
  /** The whole notebook, but only the cells in `ids` carry anything. */
  doc: NotebookDocument
  ids: string[]
  snapshot: DisciplineSnapshot | null
  part: ShotPart
  theme: ShotTheme
  flow?: FlowShot
}

/** The Flow panel instead of cells. */
export interface FlowShot {
  open: 'auto' | 'all' | 'folded'
  width: number
  /** The cell in focus, with what it needs and feeds. */
  focus: string | null
}

export interface ShotBox {
  id: string
  top: number
  bottom: number
}

/** What it measured once everything was drawn. */
export interface ShotLayout {
  boxes: ShotBox[]
  /** Outputs that need scripts, which never run for a picture. */
  scripted: string[]
  /** Not everything had settled when time ran out. */
  late: boolean
}

export interface ShotPage {
  top: number
  height: number
  ids: string[]
}

/**
 * Pages that break between cells. Only a cell taller than a page is split.
 * A cell that cannot be shown whole on the last page waits for the next call,
 * unless it is the only one.
 */
export function shotPages(boxes: ShotBox[], pageHeight: number, maxPages: number): { pages: ShotPage[]; next: string | null; cut: string | null } {
  const pages: ShotPage[] = []
  let open: ShotPage | null = null
  for (const b of boxes) {
    const height = Math.max(1, b.bottom - b.top)
    if (open && b.bottom - open.top <= pageHeight) {
      open.height = b.bottom - open.top
      open.ids.push(b.id)
      continue
    }
    open = null
    const needs = Math.ceil(height / pageHeight)
    const room = maxPages - pages.length
    if (needs > room && pages.length > 0) return { pages, next: b.id, cut: null }
    for (let i = 0; i < Math.min(needs, room); i++) {
      pages.push({ top: b.top + i * pageHeight, height: Math.min(pageHeight, height - i * pageHeight), ids: [b.id] })
    }
    if (needs > room) {
      const after = boxes[boxes.indexOf(b) + 1]
      return { pages, next: after?.id ?? null, cut: b.id }
    }
    if (needs === 1) open = pages.at(-1)!
  }
  return { pages, next: null, cut: null }
}
