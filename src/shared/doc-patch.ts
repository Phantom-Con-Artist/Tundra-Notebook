import type { NotebookCell, NotebookDocument } from './types'

/** A document change that carries only the cells that differ. */
export interface DocumentPatch {
  id: string
  /** The revision this applies to. */
  base: number
  doc: Omit<NotebookDocument, 'cells'>
  order: string[]
  changed: NotebookCell[]
}

export type DocumentUpdate = { full: NotebookDocument } | { patch: DocumentPatch }

/** Cells are replaced, never mutated, so identity tells what changed. */
export function diffDocument(
  prev: NotebookDocument | null,
  next: NotebookDocument
): DocumentUpdate {
  if (!prev || prev.id !== next.id || prev.revision === undefined) return { full: next }
  const before = new Set(prev.cells)
  const { cells, ...doc } = next
  return {
    patch: {
      id: next.id,
      base: prev.revision,
      doc,
      order: cells.map((c) => c.id),
      changed: cells.filter((c) => !before.has(c))
    }
  }
}

/** Null when the patch does not follow from `prev`; ask for the whole document then. */
export function applyPatch(
  prev: NotebookDocument | null,
  patch: DocumentPatch
): NotebookDocument | null {
  if (!prev || prev.id !== patch.id || prev.revision !== patch.base) return null
  const byId = new Map(prev.cells.map((c) => [c.id, c]))
  for (const c of patch.changed) byId.set(c.id, c)
  const cells: NotebookCell[] = []
  for (const id of patch.order) {
    const cell = byId.get(id)
    if (!cell) return null
    cells.push(cell)
  }
  return { ...patch.doc, cells }
}
