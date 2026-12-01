import DOMPurify from 'dompurify'

/** Richest first. Plain text comes before unknown vendor types. */
const PREFERENCE = [
  'text/html',
  'text/markdown',
  'text/latex',
  'image/svg+xml',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/json',
  'text/plain'
]

export function pickMime(data: Record<string, unknown>): string | null {
  const present = Object.keys(data).filter((k) => data[k] !== undefined && data[k] !== '')
  return PREFERENCE.find((m) => present.includes(m)) ?? present[0] ?? null
}

export function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.join('')
  return value === undefined ? '' : JSON.stringify(value, null, 2)
}

/** FORCE_BODY keeps a leading <style>, which table renderers rely on. */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    FORCE_BODY: true,
    FORBID_TAGS: ['form'],
    // Links must use the frame's base target, never replace its content
    FORBID_ATTR: ['target']
  })
}

export function hasActiveContent(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  if (doc.querySelector('script, iframe, object, embed')) return true
  return Array.from(doc.querySelectorAll('*')).some((el) =>
    Array.from(el.attributes).some((a) => a.name.startsWith('on'))
  )
}

/** Half of a character: cannot be put in a URL. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** Shown through <img>, where scripts and network requests never run. */
export function safeSvgUrl(svg: string): string {
  const withNs = /<svg[^>]*\sxmlns=/.test(svg)
    ? svg
    : svg.replace(/<svg/, '<svg xmlns="http://www.w3.org/2000/svg"')
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withNs.replace(LONE, '\uFFFD'))}`
}
