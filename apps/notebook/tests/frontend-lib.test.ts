// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { renderMarkdown } from '@renderer/lib/markdown'
import { pickMime, safeSvgUrl, sanitizeHtml, hasActiveContent } from '@renderer/lib/mime'
import { clip } from '@renderer/lib/clip'
import { shareCells } from '@renderer/lib/share-cells'
import { kernelCompletions, toCodePoint, fromCodePoint } from '@renderer/lib/completion'
import { minChange } from '@renderer/lib/min-change'
import { ago, filterNotebooks, folders } from '@renderer/lib/vault-view'
import { commandFor } from '@renderer/lib/keymap'

describe('markdown', () => {
  it('renders GFM and math', () => {
    expect(renderMarkdown('**b** $x^2$')).toMatch(/<strong>b<\/strong>.*katex/s)
    expect(renderMarkdown('$$\n\\int_0^1 x\n$$')).toContain('katex-display')
    expect(renderMarkdown('| a |\n|---|\n| 1 |')).toContain('<table>')
  })
  it('does not treat prices, escapes or code as math', () => {
    for (const s of ['costs $5 and $10', '`$x$`', '\\$x\\$', '```\n$x$\n```']) {
      expect(renderMarkdown(s)).not.toContain('katex')
    }
  })
  it('keeps _ and * inside math away from emphasis', () => {
    expect(renderMarkdown('$a_1 * b_1 * c$')).not.toContain('<em>')
  })
  it('shows bad math instead of throwing', () => expect(renderMarkdown('$\\frac{$')).toContain('\\frac'))
  it.each([
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '[x](javascript:alert(1))',
    '<iframe src="https://e.vil"></iframe>', '<svg><script>alert(1)</script></svg>',
    '$\\href{javascript:alert(1)}{x}$', '<form action="https://e.vil"><input></form>', '<style>*{display:none}</style>'
  ])('removes active content: %s', (s) => {
    const d = document.createElement('div')
    d.innerHTML = renderMarkdown(s)
    expect(d.querySelector('script,iframe,form,style,[onerror],a[href^="javascript"]')).toBeNull()
  })
})

it('markdown cannot restyle the app, but math keeps its layout', () => {
  expect(renderMarkdown('<a style="position:fixed;inset:0">x</a>')).not.toContain('style')
  expect(renderMarkdown('$\\frac{a}{b}$')).toContain('style=')
})

describe('mime', () => {
  const p = (...keys: string[]) => pickMime(Object.fromEntries(keys.map((k) => [k, 'x'])))
  it('prefers rich over plain and falls back sensibly', () => {
    expect(p('text/plain', 'text/html')).toBe('text/html')
    expect(p('text/plain', 'image/png')).toBe('image/png')
    expect(p('text/plain', 'application/json')).toBe('application/json')
    expect(p('text/plain', 'application/vnd.jupyter.widget-view+json')).toBe('text/plain')
    expect(p('application/vnd.custom+json')).toBe('application/vnd.custom+json')
    expect(p('text/html', 'application/vnd.plotly.v1+json')).toBe('text/html')
    expect(pickMime({})).toBeNull()
  })
  it('sanitizes HTML but keeps tables and their styles', () => {
    const out = sanitizeHtml('<style>td{color:red}</style><a target="_self" href="https://e">l</a><table onclick="x()"><tr><td>1</td></tr></table><script>x()</script>')
    expect(out).toContain('<td>1</td>')
    expect(out).toContain('<style>')
    expect(out).not.toMatch(/script|onclick|target/)
  })
  it('knows which HTML needs scripts', () => {
    expect(hasActiveContent('<table></table>')).toBe(false)
    expect(hasActiveContent('<div></div><script src=x></script>')).toBe(true)
    expect(hasActiveContent('<button onclick="x()">')).toBe(true)
  })
  it('SVG becomes an image URL so its scripts cannot run', () => {
    const url = safeSvgUrl('<svg width="1"><text>é</text></svg>')
    expect(url).toMatch(/^data:image\/svg\+xml/)
    expect(decodeURIComponent(url)).toContain('xmlns="http://www.w3.org/2000/svg"')
  })
})

describe('clip', () => {
  it('leaves small text alone and keeps both ends of large text', () => {
    expect(clip('a\nb')).toEqual({ text: 'a\nb', hidden: 0 })
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n')
    const c = clip(big)
    expect(c.text).toContain('line 0\n')
    expect(c.text.endsWith('line 4999')).toBe(true)
    expect(c.hidden).toBeGreaterThan(4000)
  })
  it('handles one enormous line', () => {
    const c = clip('x'.repeat(2_000_000))
    expect(c.text.length).toBeLessThan(120_000)
    expect(c.hidden).toBeGreaterThan(0)
  })
})

describe('shareCells', () => {
  const cell = (id: string, source: string) => ({ id, source, cell_type: 'code', metadata: {}, execution_count: null, outputs: [{ output_type: 'stream', name: 'stdout', text: 'a' }] }) as never
  it('reuses unchanged cells so they do not re-render', () => {
    const a = [cell('1', 'x'), cell('2', 'y')] as never[]
    const b = structuredClone(a) as Array<{ source: string }>
    b[1].source = 'z'
    const r = shareCells(a, b as never)
    expect(r[0]).toBe(a[0])
    expect(r[1]).not.toBe(a[1])
  })
})

describe('completion', () => {
  it('converts cursor positions around emoji', () => {
    expect(toCodePoint('😀x', 3)).toBe(2)
    expect(fromCodePoint('😀x', 2)).toBe(3)
  })
  const run = (doc: string, over = {}, explicit = false) => {
    const complete = vi.fn(async () => ({ matches: ['df.head', 'df.hist'], cursorStart: 0, cursorEnd: doc.length }))
    const src = kernelCompletions({ isIdle: () => true, complete, ...over })
    return { complete, result: src(new CompletionContext(EditorState.create({ doc }), doc.length, explicit)) }
  }
  it('asks the kernel and maps the range', async () => {
    const { result } = run('df.h')
    expect(await result).toMatchObject({ from: 0, options: [{ label: 'df.head' }, { label: 'df.hist' }] })
  })
  it('does not ask a busy kernel, or when nothing was typed', async () => {
    const busy = run('df.h', { isIdle: () => false })
    await busy.result
    expect(busy.complete).not.toHaveBeenCalled()
    const blank = run('df. ')
    await blank.result
    expect(blank.complete).not.toHaveBeenCalled()
  })
  it('survives a kernel error', async () => {
    const { result } = run('df.h', { complete: async () => { throw new Error('x') } })
    expect(await result).toBeNull()
  })
})

describe('command-mode keys', () => {
  const key = (k: string, over = {}) => commandFor({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over } as KeyboardEvent, null)
  it('follows Jupyter habits', () => {
    expect(key('a')).toBe('insertAbove')
    expect(key('b')).toBe('insertBelow')
    expect(key('m')).toBe('toMarkdown')
    expect(key('y')).toBe('toCode')
    expect(key('j')).toBe('selectNext')
    expect(key('ArrowUp')).toBe('selectPrevious')
    expect(key('Enter')).toBe('edit')
    expect(key('Enter', { shiftKey: true })).toBe('runAdvance')
    expect(key('Enter', { ctrlKey: true })).toBe('runStay')
    expect(key('Enter', { altKey: true })).toBe('runInsert')
    expect(key('z')).toBe('undoDelete')
    expect(key('F8')).toBe('nextProblem')
  })
  it('needs D twice, and leaves system shortcuts alone', () => {
    expect(key('d')).toBeNull()
    const d = { key: 'd', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false } as KeyboardEvent
    expect(commandFor(d, 'd')).toBe('deleteCell')
    expect(key('c', { ctrlKey: true })).toBeNull()
    expect(key('a', { metaKey: true })).toBeNull()
  })
})

describe('minChange', () => {
  it.each([['abc', 'abXc'], ['aaa', 'aa'], ['', 'x'], ['x', ''], ['abab', 'ab'], ['rate = 1', 'rate = 2']])('%s -> %s', (a, b) => {
    const c = minChange(a, b)!
    expect(a.slice(0, c.from) + c.insert + a.slice(c.to)).toBe(b)
  })
  it('is null for equal text and touches only the difference', () => {
    expect(minChange('a', 'a')).toBeNull()
    expect(minChange('hello world', 'hello there world')!.from).toBeGreaterThanOrEqual(6)
  })
})

describe('vault view', () => {
  const n = (name: string, over = {}) => ({ path: `/v/${name}`, name, folder: '', inVault: true, pinned: false, modifiedAt: 0, lastOpenedAt: null, title: '', preview: '', ...over }) as never
  const names = (list: Array<{ name: string }>) => list.map((x) => x.name)
  it('searches names, titles and code; pins come first', () => {
    const all = [n('a', { preview: 'import pandas' }), n('b', { title: 'Melt' }), n('c', { pinned: true })]
    expect(names(filterNotebooks(all, 'all', 'pandas', 'name'))).toEqual(['a'])
    expect(names(filterNotebooks(all, 'all', 'MELT', 'name'))).toEqual(['b'])
    expect(names(filterNotebooks(all, 'all', '', 'name'))).toEqual(['c', 'a', 'b'])
  })
  it('folders include children but not lookalikes', () => {
    const all = [n('x', { folder: 'ice' }), n('y', { folder: 'ice/deep' }), n('z', { folder: 'iceberg' })]
    expect(names(filterNotebooks(all, 'folder:ice', '', 'name'))).toEqual(['x', 'y'])
    expect(folders(all).map((f) => [f.path, f.count, f.depth])).toEqual([['ice', 2, 0], ['ice/deep', 1, 1], ['iceberg', 1, 0]])
  })
  it('natural sort and friendly times', () => {
    expect(names(filterNotebooks([n('day 10'), n('day 2')], 'all', '', 'name'))).toEqual(['day 2', 'day 10'])
    const now = new Date(2026, 5, 10, 12).getTime()
    expect(ago(now - 5000, now)).toBe('just now')
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago')
    expect(ago(now - 20 * 3600_000, now)).toBe('yesterday')
    expect(ago(now - 3 * 86_400_000, now)).toBe('3 days ago')
  })
})

describe('kernel notes in words', async () => {
  const { noteWord, sayNote, noteKey, fromKey } = await import('../src/renderer/src/lib/kernel-notes')
  const at = (id: string): number | null => ({ a: 3, b: 4 })[id] ?? null
  it('one word, the most pressing', () => {
    expect(noteWord([{ kind: 'ghost', name: 'x', why: 'edited', level: 'warning' }, { kind: 'undefined', name: 'y', why: 'nowhere', level: 'error' }])).toEqual({ word: 'UNDEFINED', level: 'error' })
    expect(noteWord([{ kind: 'ghost', name: 'x', why: 'edited', level: 'warning' }, { kind: 'old_value', name: 'y', from: 'a', why: 'other', level: 'warning' }])).toEqual({ word: 'OLD VALUE', level: 'warning' })
    expect(noteWord([])).toBeNull()
    expect(noteWord([{ kind: 'old_value', name: 'x', from: 'a', why: 'other', level: 'info' }])).toBeNull()
  })
  it('sentences that name cells by number, and deleted ones as deleted', () => {
    expect(sayNote({ kind: 'old_value', name: 'df', from: 'a', why: 'other', level: 'warning' }, at)).toBe('df comes from cell 3, not from the nearest cell above that makes it.')
    expect(sayNote({ kind: 'undefined', name: 'cfg', from: 'gone', why: 'held', level: 'warning' }, at)).toBe('Nothing above makes cfg. It works now only because the kernel still holds it, from a cell that was deleted.')
  })
  it('a key that is the same for the same notes', () => {
    const notes = [{ kind: 'ghost' as const, name: 'x', why: 'edited' as const, level: 'warning' as const }]
    expect(fromKey(noteKey(notes))).toEqual(notes)
    expect(noteKey(undefined)).toBe('')
  })
})
