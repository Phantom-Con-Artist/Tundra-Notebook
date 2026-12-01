import { StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { lineDiff } from '@shared/history'

/** The text to compare with, or null for no comparison. */
export const setBaseline = StateEffect.define<string | null>()

class Removed extends WidgetType {
  constructor(private readonly lines: string[]) {
    super()
  }
  override eq(other: Removed): boolean {
    return other.lines.join('\n') === this.lines.join('\n')
  }
  override toDOM(): HTMLElement {
    const box = document.createElement('div')
    box.className = 'cm-agent-removed'
    box.setAttribute('aria-label', `Removed by an agent: ${this.lines.join('\n')}`)
    for (const line of this.lines) {
      const row = document.createElement('div')
      row.textContent = line || ' '
      box.append(row)
    }
    return box
  }
  override ignoreEvent(): boolean {
    return true
  }
}

const added = Decoration.line({ class: 'cm-agent-added' })

/** Lines the agent wrote, and the lines they replaced, in place. */
export function diffDecorations(state: EditorState, text: string): DecorationSet {
  // The editor holds every line ending as one character
  const baseline = text.replace(/\r\n?/g, '\n')
  const now = state.doc.toString()
  if (now === baseline) return Decoration.none
  const out: Array<Range<Decoration>> = []
  let line = 1
  let gone: string[] = []
  const flush = (): void => {
    if (!gone.length) return
    const widget = new Removed(gone)
    gone = []
    if (line <= state.doc.lines) out.push(Decoration.widget({ widget, block: true, side: -1 }).range(state.doc.line(line).from))
    else out.push(Decoration.widget({ widget, block: true, side: 1 }).range(state.doc.length))
  }
  for (const d of lineDiff(baseline, now)) {
    if (d.kind === 'del') {
      gone.push(d.text)
      continue
    }
    flush()
    if (d.kind === 'add' && line <= state.doc.lines) out.push(added.range(state.doc.line(line).from))
    line++
  }
  flush()
  return Decoration.set(out, true)
}

interface DiffState {
  baseline: string | null
  decorations: DecorationSet
}

const field = StateField.define<DiffState>({
  create: () => ({ baseline: null, decorations: Decoration.none }),
  update(value, tr) {
    let baseline = value.baseline
    for (const e of tr.effects) if (e.is(setBaseline)) baseline = e.value
    if (baseline === value.baseline && !tr.docChanged) return value
    return { baseline, decorations: baseline === null ? Decoration.none : diffDecorations(tr.state, baseline) }
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations)
})

export const agentDiff = (): Extension => field
