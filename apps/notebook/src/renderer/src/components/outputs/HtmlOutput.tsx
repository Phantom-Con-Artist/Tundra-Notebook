import { useEffect, useMemo, useRef, useState } from 'react'
import words from '@fontsource-variable/ysabeau-office/files/ysabeau-office-latin-wght-normal.woff2?url'
import { useUiStore } from '@renderer/stores/ui-store'
import { hasActiveContent, sanitizeHtml } from '@renderer/lib/mime'

const CSP =
  "default-src 'none'; img-src data: blob: https:; media-src data: https:; font-src data: https:; style-src 'unsafe-inline' https:"

function frameStyle(): string {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string): string => css.getPropertyValue(name)
  // Custom properties keep light-dark(), so the frame needs the same scheme to resolve them
  return `html{color-scheme:${css.colorScheme}}body{margin:0;padding:2px 0;font:500 16px/1.4 ${v('--words')};color:${v('--ink')};background:transparent}table{border:0!important;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{padding:3px 0 3px 24px;border:0;border-bottom:1px solid ${v('--line')};text-align:right}:is(th,td):first-child{padding-left:0;text-align:left}th{font-weight:680}a{color:inherit}`
}

let face: Promise<ArrayBuffer | null> | undefined
/** Frames load nothing from the app, so its typeface is handed to them as bytes. */
async function giveFont(el: HTMLIFrameElement): Promise<void> {
  face ??= fetch(words).then((r) => r.arrayBuffer()).catch(() => null)
  const bytes = await face
  const win = el.contentWindow as (Window & typeof globalThis) | null
  if (!bytes || !win?.document) return
  const font = new win.FontFace('Ysabeau Office Variable', bytes, { weight: '1 1000' })
  win.document.fonts.add(font)
  await font.load()
}

function useThemeVersion(): number {
  const [version, bump] = useState(0)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const on = (): void => bump((n) => n + 1)
    window.addEventListener('tundra-theme', on)
    media.addEventListener('change', on)
    return () => {
      window.removeEventListener('tundra-theme', on)
      media.removeEventListener('change', on)
    }
  }, [])
  return version
}

/** Cleaned HTML, scripts impossible, sized to its content. */
function StaticHtml({ html }: { html: string }) {
  const theme = useThemeVersion()
  const frame = useRef<HTMLIFrameElement | null>(null)
  const [height, setHeight] = useState(24)
  const srcDoc = useMemo(
    () =>
      `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><base target="_blank"><style>${frameStyle()}</style><body>${sanitizeHtml(html)}`,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [html, theme]
  )
  useEffect(() => {
    const el = frame.current
    if (!el) return
    let observer: ResizeObserver | undefined
    const measure = (): void => {
      const body = el.contentDocument?.body
      if (body) setHeight(Math.min(Math.ceil(body.scrollHeight) + 4, useUiStore.getState().capture ? 8000 : 640))
    }
    const onLoad = (): void => {
      measure()
      void giveFont(el).then(measure).catch(() => {})
      observer?.disconnect()
      const body = el.contentDocument?.body
      if (body) {
        observer = new ResizeObserver(measure)
        observer.observe(body)
      }
    }
    el.addEventListener('load', onLoad)
    return () => {
      el.removeEventListener('load', onLoad)
      observer?.disconnect()
    }
  }, [])
  return (
    <iframe
      ref={frame}
      title="HTML output"
      sandbox="allow-same-origin allow-popups"
      srcDoc={srcDoc}
      style={{ height }}
      className="html-frame"
    />
  )
}

/** Scripts run only after a click, in a frame with no access to the app. */
export function HtmlOutput({ html }: { html: string }) {
  const active = useMemo(() => hasActiveContent(html), [html])
  // Approval is for this exact content, never for whatever replaces it
  const [allowedFor, setAllowedFor] = useState<string | null>(null)
  if (!active) return <StaticHtml html={html} />
  if (allowedFor !== html) {
    return (
      <div className="html-block">
        <StaticHtml html={html} />
        <p className="output-note">
          This output contains scripts.{' '}
          <button type="button" className="link" onClick={() => setAllowedFor(html)}>
            Run them in a sandbox
          </button>
        </p>
      </div>
    )
  }
  return (
    <iframe
      title="Interactive output"
      sandbox="allow-scripts allow-popups"
      srcDoc={`<!doctype html><meta charset="utf-8"><base target="_blank"><style>${frameStyle()}</style>${html}`}
      className="html-frame html-frame-active"
    />
  )
}
