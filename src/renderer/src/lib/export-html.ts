import AnsiConverter from 'ansi-to-html'
import createDOMPurify from 'dompurify'
import katex from 'katex'
import words from '@fontsource-variable/ysabeau-office/files/ysabeau-office-latin-wght-normal.woff2?url'
import mono from '@fontsource/commit-mono/files/commit-mono-latin-400-normal.woff2?url'
import type { DisciplineSnapshot } from '@shared/discipline'
import type { CellOutput, NotebookDocument } from '@shared/types'
import { lookOf } from './cell-state'
import { asText, pickMime, safeSvgUrl, sanitizeHtml } from './mime'
import { paintPython } from './paint'
import { renderMarkdownWith } from './markdown'

const RASTER = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const purify = createDOMPurify(window)
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const ansi = new AnsiConverter({ fg: 'inherit', bg: 'transparent', escapeXML: true, colors: { 1: '#a3222b', 2: '#1f6b4c', 3: '#7a5200', 4: '#1f5fa8', 5: '#6a3fa0', 6: '#1f5fa8' } })

async function font(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:font/woff2;base64,${btoa(bin)}`
}

/** MathML needs no stylesheet or fonts, so the file stays whole on its own. */
const math = (tex: string, displayMode: boolean): string =>
  katex.renderToString(tex, { displayMode, output: 'mathml', throwOnError: false, trust: false, maxExpand: 500 })

function output(o: CellOutput): string {
  if (o.output_type === 'stream') return `<pre class="out">${ansi.toHtml(asText(o.text))}</pre>`
  if (o.output_type === 'error') {
    const trace = o.traceback?.length ? o.traceback.join('\n') : ''
    return `<div class="fail"><p><b>${esc(o.ename)}</b> ${esc(o.evalue.split('\n')[0] ?? '')}</p>${trace ? `<pre class="out">${ansi.toHtml(trace)}</pre>` : ''}</div>`
  }
  const data = o.data ?? {}
  const mime = pickMime(data)
  if (!mime) return ''
  const text = asText(data[mime])
  if (mime === 'image/svg+xml') return `<img alt="Output" src="${esc(safeSvgUrl(text))}">`
  if (RASTER.has(mime)) return `<img alt="${esc(asText(data['text/plain']) || 'Output')}" src="data:${mime};base64,${text.replace(/[^A-Za-z0-9+/=]/g, '')}">`
  if (mime.startsWith('image/')) return '<p>An image of a kind that cannot be shown.</p>'
  if (mime === 'text/html') return `<div class="rich">${purify.sanitize(sanitizeHtml(text), { FORBID_TAGS: ['style', 'form', 'iframe', 'link'] })}</div>`
  if (mime === 'text/markdown') return `<div class="prose">${renderMarkdownWith(text, math)}</div>`
  if (mime === 'text/latex') return math(text.trim().replace(/^\$+|\$+$/g, ''), true)
  return `<pre class="out">${ansi.toHtml(text)}</pre>`
}

const CSS = (a: string, b: string): string => `
@font-face{font-family:W;src:url(${a}) format("woff2");font-weight:1 1000}
@font-face{font-family:M;src:url(${b}) format("woff2");font-weight:400}
:root{--ground:oklch(0.975 0.006 247);--lit:oklch(0.993 0.0035 85);--ink:oklch(0.235 0.032 264);--soft:oklch(0.43 0.028 258);--line:oklch(0.868 0.0175 250)}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--ground);color:var(--ink);font:500 1.0625rem/1.55 W,Candara,"Gill Sans",sans-serif;padding:clamp(1.5rem,5vw,4.5rem) clamp(1rem,5vw,4rem)}
main{max-width:62rem;margin:0 auto;display:grid;grid-template-columns:minmax(0,1fr);gap:1.25rem}
h1,h2,h3{line-height:1.15;font-weight:650;letter-spacing:-.012em;text-wrap:balance}
h1{font-size:clamp(1.625rem,1.2rem + 1.2vw,2.1875rem)}h2{font-size:1.625rem;margin-top:1rem}h3{font-size:1.375rem}
.prose{max-width:68ch}.prose>*+*{margin-top:.6rem}.prose ul,.prose ol{padding-left:1.4em}.prose code{font:.86em M,ui-monospace,monospace}
pre{font:400 .875rem/1.6 M,ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.code{background:var(--lit);border:1px solid var(--line);border-radius:10px;padding:.7rem 1rem}
.cell{display:grid;gap:.5rem;grid-template-columns:minmax(0,1fr)}.outs{display:grid;gap:.5rem;padding-left:1rem;justify-items:start;grid-template-columns:minmax(0,1fr)}
.word{font-size:.8125rem;font-weight:700;letter-spacing:.03em;color:var(--soft)}
.kw{color:oklch(0.44 0.12 300)}.str{color:oklch(0.46 0.085 135)}.num{color:oklch(0.48 0.105 12)}.fn{color:oklch(0.42 0.085 255)}.com{color:oklch(0.495 0.024 256);font-style:italic}
table{border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{padding:3px 1.5rem 3px 0;border-bottom:1px solid var(--line);text-align:left}th{font-weight:680}
img{max-width:100%;background:#fff}blockquote{padding-left:1rem;border-left:2px solid var(--line);color:var(--soft)}
.fail b{color:oklch(0.49 0.18 25)}a{color:inherit}footer{margin-top:2rem;color:var(--soft);font-size:.875rem}
@media print{body{background:none;padding:0;font-size:10.5pt}pre{font-size:8.5pt}.code{break-inside:avoid;border-color:#ccc}h1,h2,h3{break-after:avoid}img,table{break-inside:avoid}}`

/** One file that looks the same anywhere: no scripts, no network. */
export async function notebookHtml(doc: NotebookDocument, snapshot: DisciplineSnapshot | null): Promise<string> {
  const [a, b] = await Promise.all([font(words), font(mono)])
  const name = doc.name.replace(/\.ipynb$/, '')
  const title = doc.cells.map((c) => (c.cell_type === 'markdown' ? /^#\s+(.+)$/m.exec(c.source)?.[1] : undefined)).find(Boolean)?.replace(/[*_`]/g, '') ?? name
  const cells = doc.cells
    .filter((c) => c.source.trim() || c.outputs.length)
    .map((c) => {
      if (c.cell_type === 'markdown') return `<section class="prose">${renderMarkdownWith(c.source, math)}</section>`
      const state = c.cell_type === 'code' ? snapshot?.states[c.id] : undefined
      // Only what a reader must know: this output does not belong to this code
      const word = state && (state.state === 'stale' || state.state === 'error') ? `<p class="word">${lookOf(state).label}${state.state === 'stale' ? ': the code changed after this output' : ''}</p>` : ''
      const code = paintPython(c.source).map((p) => (p.cls ? `<span class="${p.cls}">${esc(p.text)}</span>` : esc(p.text))).join('')
      const outs = c.outputs.map(output).join('')
      return `<section class="cell"><pre class="code">${c.cell_type === 'code' ? code : esc(c.source)}</pre>${word}${outs ? `<div class="outs">${outs}</div>` : ''}</section>`
    })
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
<title>${esc(title)}</title><style>${CSS(a, b)}</style></head>
<body><main>
${cells.join('\n')}
<footer>Exported from ${esc(doc.name)} with Tundra, ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.</footer>
</main></body></html>
`
}
