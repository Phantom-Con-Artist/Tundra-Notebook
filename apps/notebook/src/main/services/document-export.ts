import { BrowserWindow, nativeImage } from 'electron'
import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { DisciplineSnapshot } from '@shared/discipline'
import { doubts } from '@shared/export-marks'
import type { CellOutput, NotebookDocument } from '@shared/types'

const text = (v: unknown): string => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '')
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g

/** A path inside a Markdown link. */
const link = (path: string): string => encodeURI(path.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')).replace(/\(/g, '%28').replace(/\)/g, '%29')

/** A fence longer than any run of backticks inside it. */
function fence(body: string, lang = ''): string {
  let longest = 2
  for (const m of body.matchAll(/`+/g)) longest = Math.max(longest, m[0].length)
  const f = '`'.repeat(longest + 1)
  return `${f}${lang}\n${body.replace(/\n$/, '')}\n${f}`
}

/** Text that stays text in Markdown, on one line. */
const escapeMd = (t: string): string => t.replace(/\s+/g, ' ').replace(/([\\`*_[\]<>#|~])/g, '\\$1')

export interface MarkdownExport {
  markdown: string
  /** Files that go in a folder beside it. */
  images: Array<{ name: string; data: Buffer }>
}

export function toMarkdown(doc: NotebookDocument, folder: string, snapshot: DisciplineSnapshot | null = null): MarkdownExport {
  const found = doubts(doc.cells, snapshot)
  const images: MarkdownExport['images'] = []
  const parts: string[] = []
  const output = (o: CellOutput): void => {
    if (o.output_type === 'stream') parts.push(fence(text(o.text).replace(ANSI, ''), 'text'))
    else if (o.output_type === 'error') parts.push(fence((o.traceback?.join('\n') || `${o.ename}: ${o.evalue}`).replace(ANSI, ''), 'text'))
    else {
      const d = o.data ?? {}
      const image = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].find((m) => d[m])
      if (image) {
        const name = `output-${images.length + 1}.${image.slice(6).replace('jpeg', 'jpg')}`
        images.push({ name, data: Buffer.from(text(d[image]), 'base64') })
        parts.push(`![Output](${link(`${folder}/${name}`)})`)
      } else if (d['image/svg+xml']) {
        const name = `output-${images.length + 1}.svg`
        images.push({ name, data: Buffer.from(text(d['image/svg+xml']), 'utf8') })
        parts.push(`![Output](${link(`${folder}/${name}`)})`)
      } else if (d['text/markdown']) parts.push(text(d['text/markdown']))
      else if (d['text/latex']) parts.push(text(d['text/latex']))
      else if (d['text/plain']) parts.push(fence(text(d['text/plain']), 'text'))
    }
  }
  for (const c of doc.cells) {
    // An emptied cell that still shows output is kept, with its mark
    if (!c.source.trim() && !(c.cell_type === 'code' && c.outputs.length)) continue
    if (c.cell_type === 'markdown') parts.push(c.source.trim())
    else {
      if (c.source.trim()) parts.push(fence(c.source, c.cell_type === 'code' ? 'python' : ''))
      // Only what a reader must know: this output may not belong to this code
      const d = found.get(c.id)
      if (d) parts.push(`> **${d.word}.** ${escapeMd(d.say)}`)
      c.outputs.forEach(output)
    }
  }
  return { markdown: parts.join('\n\n') + '\n', images }
}

/** Printed by a window with no scripts, no network and nothing of the app in it. */
export async function toPdf(html: string): Promise<Buffer> {
  const file = join(tmpdir(), `tundra-print-${randomUUID()}.html`)
  await fs.writeFile(file, html, { mode: 0o600 })
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false, partition: `print-${randomUUID()}` }
  })
  try {
    win.webContents.session.webRequest.onBeforeRequest((d, done) => done({ cancel: !d.url.startsWith('data:') && !d.url.includes('tundra-print-') }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await win.loadFile(file)
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.7, bottom: 0.7, left: 0.7, right: 0.7 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<span style="font-size:8px;width:100%;text-align:center;color:#555"><span class="pageNumber"></span> / <span class="totalPages"></span></span>'
    })
  } finally {
    win.destroy()
    await fs.rm(file, { force: true })
  }
}

const MAX_SIDE = 1400
const SEND_AS_IS = 700_000

/** Small enough to send, still sharp enough to read a chart. */
export function shrinkImage(data: Buffer, mime: string): { data: Buffer; mime: string } | null {
  if (data.length <= SEND_AS_IS) return { data, mime }
  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty()) return { data, mime }
  const { width, height } = image.getSize()
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height))
  const small = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'best' }) : image
  const png = small.toPNG()
  return png.length <= SEND_AS_IS ? { data: png, mime: 'image/png' } : { data: small.toJPEG(82), mime: 'image/jpeg' }
}

/** Drawn by a window with no scripts and no network. */
export async function drawSvg(svg: string): Promise<Buffer | null> {
  if (svg.length > 5_000_000) return null
  const file = join(tmpdir(), `tundra-print-${randomUUID()}.html`)
  // As a picture, so nothing in it can act as a page
  const src = `data:image/svg+xml;base64,${Buffer.from(/<svg[^>]*\sxmlns=/.test(svg) ? svg : svg.replace(/<svg/, '<svg xmlns="http://www.w3.org/2000/svg"')).toString('base64')}`
  await fs.writeFile(file, `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{margin:0;background:#fff;display:grid;place-items:center;height:100vh}img{max-width:100vw;max-height:100vh;min-width:60vw}</style><img src="${src}">`, { mode: 0o600 })
  const win = new BrowserWindow({ show: false, width: 1000, height: 750, webPreferences: { offscreen: true, sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false, partition: `print-${randomUUID()}` } })
  try {
    win.webContents.session.webRequest.onBeforeRequest((d, done) => done({ cancel: !d.url.startsWith('data:') && !d.url.includes('tundra-print-') }))
    await win.loadFile(file)
    const image = await Promise.race([win.webContents.capturePage(), new Promise<null>((r) => setTimeout(() => r(null), 5000))])
    return image && !image.isEmpty() ? image.toPNG() : null
  } finally {
    win.destroy()
    await fs.rm(file, { force: true })
  }
}
