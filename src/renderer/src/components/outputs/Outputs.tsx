import { memo, useMemo, useState } from 'react'
import AnsiConverter from 'ansi-to-html'
import type { CellOutput } from '@shared/types'
import { clip } from '@renderer/lib/clip'
import { renderLatex, renderMarkdown } from '@renderer/lib/markdown'
import { plain } from '@renderer/lib/failure'
import { asText, pickMime, safeSvgUrl } from '@renderer/lib/mime'
import { Failure } from './Failure'
import { HtmlOutput } from './HtmlOutput'

const COLORS = ['faint', 'error', 'fresh', 'stale', 'syn-function', 'syn-keyword', 'running', 'ink']
const ansi = new AnsiConverter({
  // Plain text takes the block's own ink, which is softer while output is old
  fg: 'inherit',
  bg: 'transparent',
  escapeXML: true,
  colors: Object.fromEntries(
    COLORS.flatMap((c, i) => [
      [i, `var(--${c})`],
      [i + 8, `var(--${c})`]
    ])
  )
})

const MAX_INLINE = 2_000_000
const SHOWN = 100

function Text({ text, tone }: { text: string; tone?: 'stderr' }) {
  const [full, setFull] = useState(false)
  const clipped = useMemo(() => clip(text), [text])
  const html = useMemo(() => ansi.toHtml(full ? text : clipped.text), [full, text, clipped])
  return (
    <>
      <pre className={`out ${tone ? `out-${tone}` : ''}`} dangerouslySetInnerHTML={{ __html: html }} />
      {clipped.hidden > 0 && (
        <button type="button" className="link" onClick={() => setFull(!full)}>
          {full ? 'Show less' : 'Show everything'}
        </button>
      )}
    </>
  )
}

function Rich({ data }: { data: Record<string, unknown> }) {
  const [forced, setForced] = useState<string | null>(null)
  const mime = pickMime(data)
  const text = useMemo(() => (mime ? asText(data[mime]) : ''), [data, mime])
  if (!mime) return null

  const alt = asText(data['text/plain']) || 'Cell output'
  if (mime.startsWith('image/')) {
    const src = mime === 'image/svg+xml' ? safeSvgUrl(text) : `data:${mime};base64,${text.replace(/\s/g, '')}`
    return <img src={src} alt={alt} className="out-image" />
  }
  if (mime !== 'text/plain' && text.length > MAX_INLINE && forced !== text) {
    return (
      <p className="output-note">
        Large {mime} output, {(text.length / 1e6).toFixed(1)} MB.{' '}
        <button type="button" className="link" onClick={() => setForced(text)}>
          Show it
        </button>
      </p>
    )
  }
  switch (mime) {
    case 'text/html':
      return <HtmlOutput html={text} />
    case 'text/markdown':
      return <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
    case 'text/latex':
      return <div className="prose" dangerouslySetInnerHTML={{ __html: renderLatex(text) }} />
    case 'text/plain':
      return <Text text={text} />
    default:
      return (
        <>
          {mime !== 'application/json' && <p className="output-note">No viewer for {mime}. Showing its data.</p>}
          <Text text={mime === 'application/json' && typeof data[mime] !== 'string' ? JSON.stringify(data[mime], null, 2) : text} />
        </>
      )
  }
}

const Output = memo(function Output({ cellId, output }: { cellId: string; output: CellOutput }) {
  if (output.output_type === 'stream') {
    return <Text text={asText(output.text)} tone={output.name === 'stderr' ? 'stderr' : undefined} />
  }
  if (output.output_type === 'error') {
    const trace = output.traceback?.length ? output.traceback.filter((t, i) => i > 0 || !/^-+$/.test(plain(t).trim())).join('\n') : ''
    return <Failure cellId={cellId} output={output} trace={trace && <Text text={trace} />} />
  }
  return <Rich data={output.data ?? {}} />
})

/** `old`: from before this kernel, this edit or this run, so shown in softer ink. */
export const Outputs = memo(function Outputs({ cellId, outputs, old }: { cellId: string; outputs: CellOutput[]; old: boolean }) {
  const [all, setAll] = useState(false)
  if (!outputs.length) return null
  const start = all ? 0 : Math.max(0, outputs.length - SHOWN)
  return (
    <div className="outputs" data-old={old || undefined}>
      {start > 0 && (
        <button type="button" className="link" onClick={() => setAll(true)}>
          Show {start} earlier outputs
        </button>
      )}
      {outputs.slice(start).map((o, i) => (
        <Output key={start + i} cellId={cellId} output={o} />
      ))}
    </div>
  )
})
