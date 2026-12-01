import { memo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useCellDiscipline } from '@renderer/stores/discipline-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'

const Light = memo(function Light({ id }: { id: string }) {
  const cell = useNotebookStore((s) => s.cellsById.get(id))
  const selected = useUiStore((s) => s.selectedId === id)
  const discipline = useCellDiscipline(id)
  if (!cell) return null
  return (
    <button
      type="button"
      tabIndex={-1}
      data-selected={selected || undefined}
      data-state={cell.cell_type === 'code' && cell.source.trim() ? discipline?.state : undefined}
      title={cell.source.trim().split('\n', 1)[0].slice(0, 60)}
      onClick={() => useUiStore.getState().select(id)}
    >
      <i />
    </button>
  )
})

/** The whole notebook at a glance, one light per cell. Click to jump there. */
export function NotebookMap() {
  const ids = useNotebookStore(useShallow((s) => s.doc?.cells.map((c) => c.id) ?? []))
  if (ids.length < 2) return null
  // The truth list and the palette are the keyboard and screen reader routes
  return (
    <div className="map" aria-hidden="true">
      {ids.map((id) => (
        <Light key={id} id={id} />
      ))}
    </div>
  )
}
