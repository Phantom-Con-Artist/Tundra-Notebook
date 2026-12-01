import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/** Editors are built as they near the screen, so a jump may have to wait for one. */
const views = new Map<string, EditorView>()
const waiting = new Map<string, number>()

function jump(view: EditorView, line: number): void {
  const at = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines))
  const indent = /^\s*/.exec(at.text)![0].length
  view.dispatch({
    selection: EditorSelection.cursor(at.from + indent),
    effects: EditorView.scrollIntoView(at.from, { y: 'nearest', yMargin: 40 })
  })
  view.focus()
}

export function registerEditor(cellId: string, view: EditorView): () => void {
  views.set(cellId, view)
  const line = waiting.get(cellId)
  waiting.delete(cellId)
  if (line) jump(view, line)
  return () => {
    if (views.get(cellId) === view) views.delete(cellId)
  }
}

export const editorOf = (cellId: string | null): EditorView | undefined => (cellId ? views.get(cellId) : undefined)

/** Call after selecting the cell in edit mode. */
export function goToLine(cellId: string, line: number): void {
  const view = views.get(cellId)
  if (view) jump(view, line)
  else waiting.set(cellId, line)
}
