/**
 * The page that draws cells for a picture. It uses the notebook's own cells, so
 * a picture looks like the screen. It has no preload and so no way to the app:
 * everything the cells would ask for goes nowhere.
 */
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@fontsource-variable/ysabeau-office/wght.css'
import '@fontsource-variable/ysabeau-office/wght-italic.css'
import '@fontsource/commit-mono/400.css'
import '@fontsource/commit-mono/400-italic.css'
import '@fontsource/commit-mono/500.css'
import type { ShotData, ShotLayout } from '@shared/shot'
import { Cell } from './components/Cell'
import { FlowPanel } from './components/Flow'
import { asText, hasActiveContent, pickMime } from './lib/mime'
import { useDisciplineStore } from './stores/discipline-store'
import { useNotebookStore } from './stores/notebook-store'
import { applyTheme, useUiStore } from './stores/ui-store'
import './index.css'
import './styles/shot.css'

const nothing = new Proxy({}, { get: (_t, name) => (name === 'platform' ? 'linux' : String(name).startsWith('on') ? () => () => {} : async () => null) })
Object.assign(window, { tundra: nothing })

const frame = (): Promise<void> => new Promise((r) => setTimeout(r, 50))
const SETTLE_MS = 5000

/** Pictures, frames and typefaces arrive late, and each moves what is below it. */
async function settle(): Promise<boolean> {
  const until = Date.now() + SETTLE_MS
  let last = -1
  let same = 0
  while (Date.now() < until) {
    await frame()
    const loaded =
      document.fonts.status === 'loaded' &&
      [...document.images].every((i) => i.complete) &&
      [...document.querySelectorAll('iframe')].every((f) => f.contentDocument?.readyState === 'complete' && [...f.contentDocument.images].every((i) => i.complete))
    const height = document.documentElement.scrollHeight
    same = loaded && height === last ? same + 1 : 0
    last = height
    if (same >= 4) return true
  }
  return false
}

async function draw(data: ShotData): Promise<ShotLayout> {
  applyTheme(data.theme)
  useUiStore.setState({ capture: true, selectedId: null })
  useNotebookStore.getState().setDoc(data.doc)
  if (data.snapshot) {
    useNotebookStore.setState({ sessions: [{ sessionId: data.snapshot.sessionId, isActive: true } as never] })
    useDisciplineStore.getState().setSnapshot(data.snapshot)
  }
  if (data.flow) {
    const { focus, open, width } = data.flow
    useUiStore.setState({ selectedId: focus })
    flushSync(() =>
      createRoot(document.getElementById('root')!).render(
        <div className="shot shot-flow" style={{ width }}>
          <FlowPanel open={open} />
        </div>
      )
    )
    const late = !(await settle())
    const boxes = [...document.querySelectorAll<HTMLElement>('.flow-tools, .flow-band, .flow-key, .flow-detail')].map((el) => {
      const box = el.getBoundingClientRect()
      return { id: el.querySelector('.flow-title')?.textContent ?? '', top: Math.floor(box.top + scrollY) - 6, bottom: Math.ceil(box.bottom + scrollY) + 6 }
    })
    return { late, scripted: [], boxes }
  }
  const first = data.doc.cells.findIndex((c) => c.id === data.ids[0])
  flushSync(() =>
    createRoot(document.getElementById('root')!).render(
      <div className="page shot" data-numbered data-part={data.part}>
        <div className="sheet" style={{ counterReset: `cell ${first}` }}>
          {data.ids.map((id) => (
            <Cell key={id} cellId={id} />
          ))}
        </div>
      </div>
    )
  )
  const late = !(await settle())
  const wanted = new Set(data.ids)
  return {
    late,
    scripted: data.doc.cells
      .filter((c) => data.part !== 'input' && wanted.has(c.id) && c.outputs.some((o) => {
        const data = 'data' in o ? o.data : undefined
        const mime = data && pickMime(data)
        return mime === 'text/html' && hasActiveContent(asText(data![mime]))
      }))
      .map((c) => c.id),
    boxes: data.ids.map((id) => {
      const box = document.getElementById(`cell-${id}`)!.getBoundingClientRect()
      return { id, top: Math.floor(box.top + scrollY) - 6, bottom: Math.ceil(box.bottom + scrollY) + 6 }
    })
  }
}

Object.assign(window, { tundraDraw: draw })
