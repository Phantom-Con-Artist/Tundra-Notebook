import { useRef, useState } from 'react'
import { clampSize, limits, setSize, show, type PanelName } from '@renderer/lib/panel-size'

const STEP = 24

/** Drag, or focus it and use the arrows. Double click puts it back. */
export function ResizeHandle({ name, label, edge }: { name: PanelName; label: string; edge: 'left' | 'right' }) {
  const el = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const [now, setNow] = useState<number | undefined>(undefined)
  const panel = (): HTMLElement => el.current!.parentElement!
  const width = (): number => Math.round(panel().getBoundingClientRect().width)
  /** Other panels in the same row, which the middle must share with. */
  const others = (): number =>
    [...(panel().parentElement?.children ?? [])]
      .filter((x) => x !== panel() && x.matches('.dock, .places, .preview, .map'))
      .reduce((sum, x) => sum + x.getBoundingClientRect().width, 0)
  const save = (px: number | null): void => {
    setSize(name, px)
    setNow(px ?? undefined)
  }
  return (
    <div
      ref={el}
      className="resize"
      data-edge={edge}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label}`}
      aria-valuemin={limits(name)[0]}
      aria-valuemax={limits(name)[1]}
      aria-valuenow={now ?? Math.round((limits(name)[0] + limits(name)[1]) / 2)}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, width: width() }
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        const moved = e.clientX - drag.current.x
        show(name, clampSize(name, drag.current.width + (edge === 'right' ? moved : -moved), others()))
      }}
      onPointerUp={() => {
        if (!drag.current) return
        drag.current = null
        save(clampSize(name, width(), others()))
      }}
      onPointerCancel={() => {
        drag.current = null
      }}
      onDoubleClick={() => save(null)}
      onKeyDown={(e) => {
        const out = edge === 'right' ? 'ArrowRight' : 'ArrowLeft'
        const back = edge === 'right' ? 'ArrowLeft' : 'ArrowRight'
        if (e.key === out || e.key === back) {
          e.preventDefault()
          e.stopPropagation()
          save(clampSize(name, width() + (e.key === out ? STEP : -STEP), others()))
        } else if (e.key === 'Home' || e.key === 'Enter') {
          e.preventDefault()
          save(null)
        }
      }}
    />
  )
}
