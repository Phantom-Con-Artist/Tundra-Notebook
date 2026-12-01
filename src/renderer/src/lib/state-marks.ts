import { EditorState, RangeSet, StateEffect, StateField, type Extension } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, hoverTooltip } from '@codemirror/view'
import type { StateMark } from '@shared/discipline'

/** A mark tied to a document position, so it follows the text while you type. */
export interface PlacedMark extends StateMark {
  from: number
  to: number
}

const LABEL: Record<StateMark['kind'], string> = {
  changed: 'CHANGED',
  new: 'NEW',
  moved: 'MOVED',
  removed: 'REMOVED'
}
/** Past this many, notes are noise; the bars still mark every line. */
const MAX_NOTES = 12

export const setMarks = StateEffect.define<StateMark[]>()

function place(state: EditorState, mark: StateMark): PlacedMark {
  const line = (n: number) => state.doc.line(Math.min(Math.max(n, 1), state.doc.lines))
  return { ...mark, from: line(mark.line).from, to: line(mark.endLine).to }
}

export const marksField = StateField.define<PlacedMark[]>({
  create: () => [],
  update(marks, tr) {
    for (const e of tr.effects) {
      if (e.is(setMarks)) return e.value.map((m) => place(tr.state, m))
    }
    if (!tr.docChanged) return marks
    return marks.map((m) => ({
      ...m,
      from: tr.changes.mapPos(m.from, -1),
      to: tr.changes.mapPos(m.to, 1)
    }))
  }
})

/** The edit that puts back the code that ran, or null when that is unsafe. */
export function undoChange(
  state: EditorState,
  mark: PlacedMark
): { from: number; to: number; insert: string } | null {
  if (!mark.revertible || mark.ranSource === undefined) return null
  if (mark.kind === 'changed') return { from: mark.from, to: mark.to, insert: mark.ranSource }
  if (mark.kind !== 'removed') return null
  if (mark.line === 0) {
    const rest = state.doc.length ? '\n' : ''
    return { from: 0, to: 0, insert: mark.ranSource + rest }
  }
  return { from: mark.to, to: mark.to, insert: '\n' + mark.ranSource }
}

/** The first line that ran and is no longer there; the whole statement is in its title. */
export function differingLine(ran: string, now: string): string {
  const lines = ran.split('\n').map((l) => l.trim())
  const kept = new Set(now.split('\n').map((l) => l.trim()))
  return lines.find((l) => l && !kept.has(l)) ?? lines[0]
}

function noteFor(view: EditorView, mark: PlacedMark): HTMLElement {
  const dom = document.createElement('span')
  dom.className = 'cm-state-note'
  dom.dataset.kind = mark.kind
  const label = document.createElement('b')
  label.textContent = LABEL[mark.kind]
  dom.append(label)
  if (mark.ranSource !== undefined) {
    const code = document.createElement('code')
    code.textContent = differingLine(mark.ranSource, view.state.sliceDoc(mark.from, mark.to))
    code.title = mark.ranSource
    dom.append(mark.kind === 'removed' ? '' : ' ran: ', code)
  }
  if (undoChange(view.state, mark)) {
    const button = document.createElement('button')
    button.type = 'button'
    button.title = 'Ctrl+Alt+Z'
    button.textContent = mark.kind === 'removed' ? 'Restore' : 'Revert'
    button.onmousedown = (e) => e.preventDefault()
    button.onclick = () => {
      const changes = undoChange(view.state, mark)
      if (changes) view.dispatch({ changes, userEvent: 'input.revert' })
    }
    dom.append(button)
  }
  return dom
}

class NoteWidget extends WidgetType {
  constructor(private readonly mark: PlacedMark) {
    super()
  }
  override eq(other: NoteWidget): boolean {
    const a = this.mark
    const b = other.mark
    return a.kind === b.kind && a.from === b.from && a.to === b.to && a.ranSource === b.ranSource
  }
  override toDOM(view: EditorView): HTMLElement {
    return noteFor(view, this.mark)
  }
  override ignoreEvent(): boolean {
    return true
  }
}

class Shape extends GutterMarker {
  constructor(
    private readonly kind: StateMark['kind'],
    private readonly title: string
  ) {
    super()
  }
  override eq(other: Shape): boolean {
    return this.kind === other.kind && this.title === other.title
  }
  override toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'cm-bar'
    el.dataset.kind = this.kind
    el.title = this.title
    el.setAttribute('aria-label', this.title)
    return el
  }
}

function marksAt(state: EditorState, pos: number): PlacedMark[] {
  const line = state.doc.lineAt(pos)
  // Text cells have no marks
  return (state.field(marksField, false) ?? []).filter((m) => m.from <= line.to && m.to >= line.from)
}

/** Keyboard route to the Revert and Restore buttons. */
export function revertAtCursor(view: EditorView): boolean {
  for (const mark of marksAt(view.state, view.state.selection.main.head)) {
    const changes = undoChange(view.state, mark)
    if (!changes) continue
    view.dispatch({ changes, userEvent: 'input.revert' })
    return true
  }
  return false
}

export function stateMarks(): Extension {
  return [
    marksField,
    gutter({
      class: 'cm-state-gutter',
      markers: (view) => {
        const doc = view.state.doc
        const ranges = []
        const seen = new Set<number>()
        for (const m of view.state.field(marksField)) {
          for (let n = doc.lineAt(m.from).number; n <= doc.lineAt(m.to).number; n++) {
            if (seen.has(n)) continue
            seen.add(n)
            ranges.push(new Shape(m.kind, LABEL[m.kind]).range(doc.line(n).from))
          }
        }
        return RangeSet.of(ranges, true)
      },
      initialSpacer: () => new Shape('changed', '')
    }),
    // What ran, beside each line that differs. A new or moved line has no old
    // statement to show, so its word appears only where the cursor is.
    EditorView.decorations.compute([marksField, 'selection', 'doc'], (state) => {
      const active = state.doc.lineAt(state.selection.main.head).number
      const notes = new Map<number, PlacedMark>()
      for (const m of state.field(marksField)) {
        const first = state.doc.lineAt(m.from).number
        const here = active >= first && active <= state.doc.lineAt(m.to).number
        const line = here ? active : first
        if ((here || m.ranSource !== undefined) && !notes.has(line) && notes.size < MAX_NOTES) notes.set(line, m)
      }
      return Decoration.set(
        [...notes]
          .sort(([a], [b]) => a - b)
          .map(([n, mark]) => Decoration.widget({ widget: new NoteWidget(mark), side: 1 }).range(state.doc.line(n).to))
      )
    }),
    hoverTooltip((view, pos) => {
      const marks = marksAt(view.state, pos)
      if (!marks.length) return null
      return {
        pos: view.state.doc.lineAt(pos).from,
        above: true,
        create: () => {
          const dom = document.createElement('div')
          dom.className = 'cm-state-tip'
          for (const m of marks) dom.append(noteFor(view, m))
          return { dom }
        }
      }
    })
  ]
}
