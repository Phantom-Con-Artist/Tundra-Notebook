import { pythonLanguage } from '@codemirror/lang-python'
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight'

const classes = tagHighlighter([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.modifier], class: 'kw' },
  { tag: [t.string, t.special(t.string)], class: 'str' },
  { tag: [t.number, t.bool, t.null], class: 'num' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName)), t.className], class: 'fn' },
  { tag: [t.comment, t.meta], class: 'com' }
])

/** Python in the editor's inks, for code that is only shown. */
export function paintPython(source: string): Array<{ text: string; cls: string }> {
  const parts: Array<{ text: string; cls: string }> = []
  let at = 0
  highlightTree(pythonLanguage.parser.parse(source), classes, (from, to, cls) => {
    if (from > at) parts.push({ text: source.slice(at, from), cls: '' })
    parts.push({ text: source.slice(from, to), cls })
    at = to
  })
  if (at < source.length) parts.push({ text: source.slice(at), cls: '' })
  return parts
}
