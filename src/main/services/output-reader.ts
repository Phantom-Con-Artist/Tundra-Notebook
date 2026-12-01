import { createHash } from 'crypto'
import { promises as fs, type Dirent } from 'fs'
import { tmpdir } from 'os'
import { extname, join, relative } from 'path'
import type { CellOutput, ErrorOutput } from '@shared/types'

/** What an agent can be handed besides text. */
export interface ImageContent {
  type: 'image'
  data: string
  mimeType: string
}

export interface Media {
  /** Make a picture small enough to send, or null when it cannot be read. */
  shrink?: (data: Buffer, mime: string) => { data: Buffer; mime: string } | null
  /** Draw an SVG, without scripts or network. */
  drawSvg?: (svg: string) => Promise<Buffer | null>
}

export interface ReadOutput {
  text: string
  /** Characters of text left out. */
  cut: number
  error: { name: string; message: string; line: number | null; code: string | null } | null
  images: ImageContent[]
  /** Copies of outputs that are not text, for tools that open files. */
  files: Array<{ path: string; kind: string; bytes: number }>
}

const HEAD = 4000
const TAIL = 3000
const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 900_000
const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_KEPT_BYTES = 512 * 1024 * 1024
const RASTER = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf',
  'text/html': 'html', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'application/json': 'json'
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const str = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('') : typeof v === 'string' ? v : '')

/** A progress bar redraws one line; only what it ended as is worth reading. */
export function settle(text: string): string {
  return text
    .replace(ANSI, '')
    .split('\n')
    .map((l) => {
      const parts = l.replace(/\r+$/, '').split('\r')
      return parts.at(-1) ?? ''
    })
    .join('\n')
}

/** The start and the end: where results and failures are. */
export function clipText(text: string, head = HEAD, tail = TAIL): { text: string; cut: number } {
  if (text.length <= head + tail) return { text, cut: 0 }
  const cut = text.length - head - tail
  return { text: `${text.slice(0, head)}\n… ${cut} characters left out; tundra_read_output reads them …\n${text.slice(-tail)}`, cut }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" }
/** Tables and prose out of HTML, for reading rather than for showing. */
export function htmlText(html: string): string {
  return html
    .slice(0, 400_000)
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/(td|th)\s*>/gi, '\t')
    .replace(/<(br|\/tr|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]{0,2000}>/g, '')
    .replace(/&(#39|[a-z]+);/gi, (m, e: string) => (Object.hasOwn(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : m))
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, '').trimStart())
    .filter(Boolean)
    .join('\n')
}

/** What a chart is, when it is data for a drawing library rather than a picture. */
export function chartText(mime: string, value: unknown): string | null {
  const o = (typeof value === 'string' ? safeJson(value) : value) as Record<string, unknown> | null
  if (!o || typeof o !== 'object') return null
  const title = (t: unknown): string => (typeof t === 'string' ? t : str((t as { text?: unknown } | undefined)?.text))
  if (/plotly/.test(mime)) {
    const traces = (Array.isArray(o.data) ? o.data : []).filter((t): t is Record<string, unknown> => t !== null && typeof t === 'object')
    const layout = (o.layout ?? {}) as Record<string, { title?: unknown }>
    const of = (v: unknown): string => (Array.isArray(v) ? `${v.length} values: ${v.slice(0, 6).map((x) => JSON.stringify(x)).join(', ')}${v.length > 6 ? ', …' : ''}` : v && typeof v === 'object' ? 'packed array' : 'none')
    return [
      `Plotly chart${title(layout.title) ? ` "${title(layout.title)}"` : ''}, ${traces.length} traces, x "${title(layout.xaxis?.title)}", y "${title(layout.yaxis?.title)}"`,
      ...traces.slice(0, 8).map((t, i) => `- ${str(t.type) || 'scatter'} ${JSON.stringify(t.name ?? `trace ${i}`)}; x ${of(t.x)}; y ${of(t.y)}`)
    ].join('\n')
  }
  if (/vega/.test(mime)) {
    const rest = Object.fromEntries(Object.entries(o).filter(([k]) => !['data', 'datasets', 'config', '$schema'].includes(k)))
    return `Vega chart: ${JSON.stringify(rest).slice(0, 2500)}`
  }
  return null
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The line of the cell that failed: its own frame comes first in the traceback. */
export function failedLine(e: ErrorOutput): number | null {
  const text = (e.traceback ?? []).join('\n').replace(ANSI, '')
  const m = /(?:Cell In\s?\[\d+\]|Input In \[\d+\]), line (\d+)/.exec(text) ?? /^\s*-+> (\d+)\b/m.exec(text)
  return m ? Number(m[1]) : null
}

let folder: Promise<string> | null = null
/** Newest last, so the oldest go first when there is too much. */
const kept = new Map<string, number>()
export async function keep(data: Buffer, mime: string): Promise<{ path: string; kind: string; bytes: number } | null> {
  if (data.length === 0 || data.length > MAX_FILE_BYTES) return null
  folder ??= fs.mkdtemp(join(tmpdir(), 'tundra-outputs-'))
  const here = folder
  const dir = await here.catch((err) => {
    if (folder === here) folder = null
    throw err
  })
  // The same output asked for again is the same file
  const path = join(dir, `output-${createHash('sha256').update(data).digest('hex').slice(0, 16)}.${EXT[mime] ?? 'bin'}`)
  const there = await fs.stat(path).catch(() => null)
  if (there?.size !== data.length) await fs.writeFile(path, data, { mode: 0o600 })
  kept.delete(path)
  kept.set(path, data.length)
  let total = [...kept.values()].reduce((a, b) => a + b, 0)
  for (const [old, bytes] of kept) {
    if (total <= MAX_KEPT_BYTES || old === path) break
    kept.delete(old)
    total -= bytes
    await fs.rm(old, { force: true }).catch(() => {})
  }
  return { path, kind: mime, bytes: data.length }
}

export async function forgetOutputs(): Promise<void> {
  const here = folder
  folder = null
  kept.clear()
  const dir = await here?.catch(() => null)
  if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
}

/** Everything a cell showed: text to read, pictures to look at, files to open. */
export async function readOutputs(outputs: CellOutput[], source: string, media: Media = {}): Promise<ReadOutput> {
  const parts: string[] = []
  const images: ImageContent[] = []
  const files: ReadOutput['files'] = []
  let error: ReadOutput['error'] = null

  const picture = async (data: Buffer, mime: string, label: string): Promise<void> => {
    const file = await keep(data, mime).catch(() => null)
    if (file) files.push(file)
    // Resizing holds up the whole app, so only for pictures that will be sent
    const room = images.length < MAX_IMAGES
    const fit = (room && media.shrink?.(data, mime)) || { data, mime }
    if (room && fit.data.length <= MAX_IMAGE_BYTES && RASTER.has(fit.mime)) {
      images.push({ type: 'image', data: fit.data.toString('base64'), mimeType: fit.mime })
      parts.push(`[${label}: attached as image ${images.length}${file ? `, also at ${file.path}` : ''}]`)
    } else parts.push(`[${label}, ${Math.round(data.length / 1024)} KB${file ? `, at ${file.path}` : ''}]`)
  }

  for (const out of outputs) {
    if (out.output_type === 'stream') {
      const t = settle(str(out.text)).replace(/\n$/, '')
      if (t) parts.push(out.name === 'stderr' ? `[stderr]\n${t}` : t)
      continue
    }
    if (out.output_type === 'error') {
      const line = failedLine(out)
      error = { name: out.ename, message: settle(out.evalue ?? '').slice(0, 2000), line, code: line ? (source.split('\n')[line - 1]?.trim() ?? null) : null }
      const trace = settle((out.traceback ?? []).join('\n'))
      parts.push(`[traceback]\n${trace || `${out.ename}: ${out.evalue}`}`)
      continue
    }
    const data = (out.data ?? {}) as Record<string, unknown>
    const plain = str(data['text/plain'])
    const before = parts.length
    for (const mime of Object.keys(data)) {
      if (RASTER.has(mime)) await picture(Buffer.from(str(data[mime]), 'base64'), mime, `${mime.slice(6).toUpperCase()} image${plain ? ` ${plain.slice(0, 120)}` : ''}`)
    }
    if (parts.length === before && str(data['image/svg+xml'])) {
      const svg = str(data['image/svg+xml'])
      const room = images.length < MAX_IMAGES
      const drawn = room ? await media.drawSvg?.(svg).catch(() => null) : null
      if (drawn) await picture(drawn, 'image/png', 'SVG image, drawn as PNG')
      const file = await keep(Buffer.from(svg), 'image/svg+xml').catch(() => null)
      if (file) files.push(file)
      if (!drawn) parts.push(`[SVG image${file ? ` at ${file.path}` : ''}]${room || !file ? `\n${clipText(svg, 1500, 300).text}` : ''}`)
    }
    for (const mime of Object.keys(data)) {
      const chart = /plotly|vega/.test(mime) ? chartText(mime, data[mime]) : null
      if (chart) parts.push(chart)
      else if (/^(audio|video)\//.test(mime) || mime === 'application/pdf') {
        const file = await keep(Buffer.from(str(data[mime]), 'base64'), mime).catch(() => null)
        parts.push(`[${mime}${file ? `, ${Math.round(file.bytes / 1024)} KB at ${file.path}` : ''}]`)
        if (file) files.push(file)
      }
    }
    if (parts.length > before) continue
    if (str(data['text/markdown'])) parts.push(str(data['text/markdown']))
    else if (str(data['text/latex'])) parts.push(str(data['text/latex']))
    else if (str(data['text/html']) && (!plain || /^<[\w.]+ object/.test(plain) || /<table/i.test(str(data['text/html'])))) {
      const html = str(data['text/html'])
      // Embedded players and pictures have no words, so the page itself is kept too
      const file = /<(img|audio|video|iframe|canvas|svg|script)\b/i.test(html) ? await keep(Buffer.from(html), 'text/html').catch(() => null) : null
      if (file) files.push(file)
      const inline = /<img[^>]+src=["']data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)["']/i.exec(html.slice(0, 8_000_000))
      if (inline) await picture(Buffer.from(inline[2], 'base64'), inline[1].toLowerCase(), 'image inside HTML')
      const words = htmlText(html)
      if (words || file) parts.push(`${words || '[HTML with nothing to read]'}${file ? `\n[HTML at ${file.path}]` : ''}`)
    } else if (data['application/json'] !== undefined) {
      const v = data['application/json']
      parts.push(typeof v === 'string' ? v : JSON.stringify(v, null, 2))
    } else if (plain) parts.push(settle(plain))
    else {
      const kinds = Object.keys(data)
      if (kinds.length) parts.push(`[output of kind ${kinds.join(', ')}]\n${JSON.stringify(data[kinds[0]] ?? null).slice(0, 1500)}`)
    }
  }
  const { text, cut } = clipText(parts.join('\n'))
  return { text, cut, error, images, files }
}

/* ------------------------------------------------- Files written while a cell ran */

export interface FileMark {
  size: number
  at: number
}
const SKIP = new Set(['node_modules', 'venv', 'env', '__pycache__', 'site-packages'])
const MAX_ENTRIES = 3000
const MAX_DEPTH = 3

/** The notebook's folder, shallowly: enough to notice a saved figure or table. */
export async function markFiles(root: string | null): Promise<Map<string, FileMark>> {
  const found = new Map<string, FileMark>()
  if (!root) return found
  let level = [root]
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
    const next: string[] = []
    for (const dir of level) {
      const entries: Dirent[] = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const e of entries) {
        if (found.size >= MAX_ENTRIES) return found
        if (e.name.startsWith('.') || SKIP.has(e.name)) continue
        const path = join(dir, e.name)
        if (e.isDirectory()) next.push(path)
        else if (e.isFile() && !e.name.endsWith('.ipynb')) {
          const s = await fs.stat(path).catch(() => null)
          if (s) found.set(path, { size: s.size, at: s.mtimeMs })
        }
      }
    }
    level = next
  }
  return found
}

export interface WrittenFile {
  path: string
  bytes: number
  change: 'new' | 'changed'
  preview?: string
  image?: ImageContent
}

const TEXTUAL = new Set(['.csv', '.tsv', '.txt', '.json', '.md', '.log', '.yaml', '.yml', '.py', '.toml', '.xml', '.html'])
const IMAGE_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const MAX_WRITTEN = 12

/** Files that appeared or changed. Something else may have written them, so nothing claims the cell did. */
export async function writtenFiles(root: string | null, before: Map<string, FileMark>, media: Media = {}): Promise<{ files: WrittenFile[]; more: number }> {
  if (!root) return { files: [], more: 0 }
  const after = await markFiles(root)
  const changed = [...after].filter(([p, m]) => {
    const was = before.get(p)
    return !was || was.size !== m.size || was.at !== m.at
  })
  const files: WrittenFile[] = []
  for (const [path, m] of changed.slice(0, MAX_WRITTEN)) {
    const ext = extname(path).toLowerCase()
    const file: WrittenFile = { path: relative(root, path), bytes: m.size, change: before.has(path) ? 'changed' : 'new' }
    if (TEXTUAL.has(ext) && m.size > 0) {
      const handle = await fs.open(path).catch(() => null)
      if (handle) {
        const buf = Buffer.alloc(Math.min(600, m.size))
        await handle.read(buf, 0, buf.length, 0).catch(() => {})
        await handle.close()
        file.preview = buf.toString('utf8').split('\n').slice(0, 5).join('\n')
      }
    } else if (IMAGE_EXT[ext] && m.size <= 20 * 1024 * 1024 && files.filter((f) => f.image).length < 2) {
      const raw = await fs.readFile(path).catch(() => null)
      const fit = raw && (media.shrink?.(raw, IMAGE_EXT[ext]) ?? { data: raw, mime: IMAGE_EXT[ext] })
      if (fit && fit.data.length <= MAX_IMAGE_BYTES) file.image = { type: 'image', data: fit.data.toString('base64'), mimeType: fit.mime }
    }
    files.push(file)
  }
  // Told once: the next cell of the same batch compares with this
  for (const [p, m] of changed) before.set(p, m)
  return { files, more: Math.max(0, changed.length - MAX_WRITTEN) }
}
