import createDOMPurify from 'dompurify'
import katex from 'katex'
import { Marked, type TokenizerAndRendererExtension } from 'marked'

type MathRenderer = (tex: string, displayMode: boolean) => string
let custom: MathRenderer | null = null
/** Marks math this render drew. New each time, so content cannot claim it. */
let token = ''

function clean(html: () => string, options: Parameters<typeof DOMPurify.sanitize>[1]): string {
  token = crypto.randomUUID()
  try {
    return (DOMPurify.sanitize(html(), options) as string).replaceAll(` data-math="${token}"`, '')
  } finally {
    token = ''
  }
}

function math(tex: string, displayMode: boolean): string {
  try {
    if (custom) return custom(tex, displayMode)
    return `<span data-math="${token}">${katex.renderToString(tex, { displayMode, throwOnError: false, trust: false, maxExpand: 500 })}</span>`
  } catch {
    const el = document.createElement('code')
    el.textContent = tex
    return el.outerHTML
  }
}

const blockMath: TokenizerAndRendererExtension = {
  name: 'blockMath',
  level: 'block',
  start: (src) => src.match(/(^|\n)\$\$/)?.index,
  tokenizer(src) {
    const m = /^\$\$([\s\S]+?)\$\$(?:\n|$)/.exec(src)
    return m ? { type: 'blockMath', raw: m[0], tex: m[1].trim() } : undefined
  },
  renderer: (token) => math(token.tex as string, true)
}

const inlineMath: TokenizerAndRendererExtension = {
  name: 'inlineMath',
  level: 'inline',
  start: (src) => {
    const i = src.indexOf('$')
    return i < 0 ? undefined : i
  },
  tokenizer(src) {
    const display = /^\$\$([^$]+?)\$\$/.exec(src)
    if (display) return { type: 'inlineMath', raw: display[0], tex: display[1], display: true }
    // Same rule as Pandoc: no space inside the dollars, no digit after the closing one
    const m = /^\$(?!\s)((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src)
    return m ? { type: 'inlineMath', raw: m[0], tex: m[1], display: false } : undefined
  },
  renderer: (token) => math(token.tex as string, Boolean(token.display))
}

const DOMPurify = createDOMPurify(window)
// Only rendered math may carry inline styles; elsewhere they could restyle the app
DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (data.attrName === 'style' && !(token && (node as Element).closest?.(`[data-math="${token}"]`))) data.keepAttr = false
})

const marked = new Marked({ gfm: true, async: false })
marked.use({ extensions: [blockMath, inlineMath] })

/** Notebooks are untrusted: everything rendered into the page passes through here. */
export function renderMarkdown(source: string): string {
  return clean(() => marked.parse(source) as string, {
    ADD_TAGS: ['semantics', 'annotation'],
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['id', 'name']
  })
}

/** The same text with math drawn another way, for files that leave the app. */
export function renderMarkdownWith(source: string, renderer: MathRenderer): string {
  custom = renderer
  try {
    return renderMarkdown(source)
  } finally {
    custom = null
  }
}

export function renderLatex(source: string): string {
  const tex = source.trim().replace(/^\$+|\$+$/g, '')
  return clean(() => math(tex, true), { ADD_TAGS: ['semantics', 'annotation'] })
}
