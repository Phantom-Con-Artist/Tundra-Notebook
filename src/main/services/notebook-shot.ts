import { BrowserWindow } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import type { DisciplineSnapshot } from '@shared/discipline'
import { shotPages, type FlowShot, type ShotData, type ShotLayout, type ShotPart, type ShotTheme } from '@shared/shot'
import type { NotebookCell, NotebookDocument } from '@shared/types'

export interface ShotRequest {
  doc: NotebookDocument
  snapshot: DisciplineSnapshot | null
  /** The cells to show, from the top. */
  ids: string[]
  part: ShotPart
  theme: ShotTheme
  maxPages: number
  flow?: FlowShot
}

export interface Shot {
  pages: Array<{ png: Buffer; ids: string[] }>
  /** The first cell that did not fit. */
  next: string | null
  /** A cell taller than all the pages. */
  cut: string | null
  scripted: string[]
  late: boolean
}

const WIDTH = 1000
const PAGE = 1400
/** No more than could fill the pages; a cell is never shorter than this. */
const SMALLEST_CELL = 48
const MAX_OUTPUT_CHARS = 40_000_000
const TIMEOUT_MS = 30_000

const weight = (c: NotebookCell): number => c.source.length + JSON.stringify(c.outputs).length

/** Cells that can be drawn at once, and the notebook with only their outputs. */
export function forDrawing(doc: NotebookDocument, ids: string[], maxPages: number): { doc: NotebookDocument; ids: string[] } {
  const byId = new Map(doc.cells.map((c) => [c.id, c]))
  const chosen: string[] = []
  let total = 0
  for (const id of [...new Set(ids)].slice(0, Math.ceil((maxPages * PAGE) / SMALLEST_CELL))) {
    const cell = byId.get(id)
    if (!cell) continue
    total += weight(cell)
    if (total > MAX_OUTPUT_CHARS && chosen.length) break
    chosen.push(id)
    if (total > MAX_OUTPUT_CHARS) break
  }
  const keep = new Set(chosen)
  const fit = (c: NotebookCell): NotebookCell =>
    !keep.has(c.id)
      ? { ...c, source: '', metadata: {}, outputs: [] }
      : weight(c) > MAX_OUTPUT_CHARS
        ? { ...c, source: c.source.slice(0, 1_000_000), metadata: {}, outputs: c.outputs.length ? [{ output_type: 'stream', name: 'stdout', text: 'This output is too large to draw.' }] : [] }
        : c
  return { ids: chosen, doc: { ...doc, cells: doc.cells.map(fit) } }
}

/** The picture of what flows needs code, and no output or settings. */
export function forFlow(doc: NotebookDocument): NotebookDocument {
  return { ...doc, metadata: {}, extra: undefined, cells: doc.cells.map((c) => ({ ...c, source: c.source.slice(0, 200_000), metadata: {}, outputs: [], extra: undefined })) }
}

/** A window that may load the app's own files and nothing else. */
function allowed(url: string, base: string): boolean {
  return url.startsWith('data:') || url.startsWith('blob:') || url.startsWith(base)
}

async function draw(r: ShotRequest): Promise<Shot> {
  const dev = process.env['ELECTRON_RENDERER_URL']
  const folder = join(__dirname, '../renderer')
  const base = dev ? `${new URL(dev).origin}/` : `${pathToFileURL(folder).href}/`
  const devSocket = dev ? `ws://${new URL(dev).host}/` : null
  const width = r.flow?.width ?? WIDTH
  const fit = r.flow ? { doc: forFlow(r.doc), ids: r.doc.cells.map((c) => c.id) } : forDrawing(r.doc, r.ids, r.maxPages)
  if (!fit.ids.length) throw new Error('There is nothing to show.')
  const win = new BrowserWindow({
    show: false,
    width,
    height: PAGE,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'tundra-shot' }
  })
  const { webContents: web } = win
  let timer: NodeJS.Timeout | undefined
  const work = async (): Promise<Shot> => {
    web.session.webRequest.onBeforeRequest((d, done) => done({ cancel: !allowed(d.url, base) && !(devSocket && d.url.startsWith(devSocket)) }))
    web.session.setPermissionRequestHandler((_w, _p, done) => done(false))
    web.on('will-frame-navigate', (e) => {
      if (e.isMainFrame || !/^about:(srcdoc|blank)/.test(e.url)) e.preventDefault()
    })
    web.setWindowOpenHandler(() => ({ action: 'deny' }))
    if (dev) await win.loadURL(new URL('shot.html', dev).href)
    else await win.loadFile(join(folder, 'shot.html'))

    web.debugger.attach('1.3')
    const height = r.maxPages * PAGE
    // Tall enough for every page, so nothing is left unbuilt for being out of sight
    await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    const data: ShotData = { doc: fit.doc, ids: fit.ids, snapshot: r.snapshot, part: r.part, theme: r.theme, ...(r.flow ? { flow: r.flow } : {}) }
    const layout = (await web.executeJavaScript(`window.tundraDraw(JSON.parse(${JSON.stringify(JSON.stringify(data))}))`)) as ShotLayout
    const { pages, next, cut } = shotPages(layout.boxes, PAGE, r.maxPages)
    const out: Shot['pages'] = []
    for (const p of pages) {
      const { data: png } = (await web.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: Math.max(0, p.top), width, height: p.height, scale: 1 }
      })) as { data: string }
      out.push({ png: Buffer.from(png, 'base64'), ids: p.ids })
    }
    if (r.flow) return { pages: out.map((p) => ({ ...p, ids: p.ids.filter(Boolean) })), next: next || null, cut: cut || null, scripted: [], late: layout.late }
    const known = new Set(r.doc.cells.map((c) => c.id))
    const seen = new Set(out.flatMap((p) => p.ids))
    return { pages: out, next: next ?? r.ids.find((id) => known.has(id) && !fit.ids.includes(id)) ?? null, cut, scripted: layout.scripted.filter((id) => seen.has(id)), late: layout.late }
  }
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('Drawing took too long.')), TIMEOUT_MS))),
      new Promise<never>((_, no) => web.once('render-process-gone', () => no(new Error('The picture could not be drawn.'))))
    ])
  } finally {
    clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }
}

let line: Promise<unknown> = Promise.resolve()
/** One at a time: each needs a window. */
export function shootNotebook(r: ShotRequest): Promise<Shot> {
  const mine = line.then(() => draw(r))
  line = mine.catch(() => {})
  return mine
}
