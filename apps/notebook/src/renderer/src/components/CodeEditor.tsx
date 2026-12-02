import { useEffect, useRef } from 'react'
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { globalCompletion, localCompletionSource, python } from '@codemirror/lang-python'
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { sourceKey, type CellDisciplineState } from '@shared/discipline'
import type { CellType } from '@shared/types'
import { runCommand, splitCell } from '@renderer/lib/actions'
import { kernelCompletions } from '@renderer/lib/completion'
import { agentDiff, setBaseline } from '@renderer/lib/agent-diff'
import { registerEditor } from '@renderer/lib/editors'
import { createEditSync } from '@renderer/lib/edit-sync'
import { minChange } from '@renderer/lib/min-change'
import { revertAtCursor, setMarks, stateMarks } from '@renderer/lib/state-marks'
import { activeSession, useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'

/** Marks that nobody has confirmed for this long are removed rather than left wrong. */
const UNCONFIRMED_MS = 1500

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.modifier], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName)), t.className], color: 'var(--syn-function)' },
  { tag: [t.comment, t.meta], color: 'var(--faint)', fontStyle: 'italic' },
  { tag: t.heading, fontWeight: '500' },
  { tag: t.strong, fontWeight: '500' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: [t.link, t.url], color: 'var(--syn-function)' }
])

const fromKernel = kernelCompletions({
  isIdle: () => activeSession()?.kernelStatus === 'idle',
  complete: (code, cursor) => window.tundra.completeCode(code, cursor)
})

async function completePython(context: CompletionContext) {
  return (
    (await fromKernel(context)) ??
    (await localCompletionSource(context)) ??
    (await globalCompletion(context))
  )
}

function language(type: CellType): Extension {
  if (type === 'code') {
    return [python(), autocompletion({ override: [completePython] }), closeBrackets(), keymap.of(closeBracketsKeymap)]
  }
  return type === 'markdown' ? [markdown(), EditorView.lineWrapping] : EditorView.lineWrapping
}

interface CodeEditorProps {
  /** Text before agents changed this cell; undefined shows no diff. */
  baseline?: string
  cellId: string
  type: CellType
  value: string
  focused: boolean
  discipline?: CellDisciplineState
}

export function CodeEditor({ cellId, type, value, focused, discipline, baseline }: CodeEditorProps) {
  const host = useRef<HTMLDivElement | null>(null)
  const view = useRef<EditorView | null>(null)
  const lang = useRef(new Compartment())
  const markTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (!host.current) return
    const command = (id: Parameters<typeof runCommand>[0]) => (): boolean => {
      runCommand(id)
      return true
    }
    let applying = false
    const store = useNotebookStore
    const sync = createEditSync({
      send: (text, base) => window.tundra.updateCell(cellId, text, base),
      latest: () => {
        const { cellsById, doc } = store.getState()
        const cell = cellsById.get(cellId)
        return cell ? { source: cell.source, revision: doc?.revision ?? 0 } : null
      },
      current: () => view.current?.state.doc.toString() ?? '',
      apply: (text) => {
        const changes = view.current && minChange(view.current.state.doc.toString(), text)
        if (!changes) return
        applying = true
        view.current!.dispatch({ changes })
        applying = false
      },
      onError: () => store.getState().notify('An edit could not be saved to the notebook.')
    })
    let shown = store.getState().cellsById.get(cellId)
    const unsubscribe = store.subscribe((s) => {
      const cell = s.cellsById.get(cellId)
      if (cell === shown) return
      shown = cell
      sync.reconcile()
    })

    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          // A picture cannot be scrolled sideways
          useUiStore.getState().capture ? EditorView.lineWrapping : [],
          Prec.highest(
            keymap.of([
              { key: 'Shift-Enter', run: command('runAdvance') },
              { key: 'Mod-Enter', run: command('runStay') },
              { key: 'Alt-Enter', run: command('runInsert') },
              { key: 'F8', run: command('nextProblem') },
              { key: 'Mod-Alt-z', run: revertAtCursor },
              {
                key: 'Mod-Shift--',
                run: (e) => {
                  void splitCell(cellId, e.state.doc.toString(), e.state.selection.main.head)
                  return true
                }
              }
            ])
          ),
          keymap.of([{ key: 'Tab', run: acceptCompletion }, ...completionKeymap]),
          // Before Escape, so an open search panel closes first
          keymap.of(searchKeymap),
          keymap.of([
            {
              key: 'Escape',
              run: () => {
                useUiStore.getState().setMode('command')
                return true
              }
            },
            {
              key: 'ArrowUp',
              run: (e) => {
                const s = e.state.selection.main
                if (!s.empty || s.head > 0) return false
                return command('selectPrevious')()
              }
            },
            {
              key: 'ArrowDown',
              run: (e) => {
                const s = e.state.selection.main
                if (!s.empty || s.head < e.state.doc.length) return false
                return command('selectNext')()
              }
            },
            ...historyKeymap,
            indentWithTab,
            ...defaultKeymap
          ]),
          history(),
          indentUnit.of('    '),
          indentOnInput(),
          bracketMatching(),
          highlightSelectionMatches(),
          syntaxHighlighting(highlight),
          lang.current.of(language(type)),
          type === 'code' ? stateMarks() : [],
          agentDiff(),
          placeholder(type === 'code' ? 'Python' : 'Write text. Markdown and $math$ work here.'),
          EditorView.contentAttributes.of({ 'aria-label': type === 'code' ? 'Code' : 'Text' }),
          EditorView.updateListener.of((u) => {
            if (u.focusChanged) {
              const ui = useUiStore.getState()
              if (u.view.hasFocus) ui.select(cellId, 'edit')
              else if (
                ui.selectedId === cellId &&
                ui.mode === 'edit' &&
                // Not when the whole window loses focus, nor for this editor's own search panel
                document.hasFocus() &&
                !u.view.dom.contains(document.activeElement)
              ) {
                queueMicrotask(() => ui.setMode('command'))
              }
            }
            if (!u.docChanged) return
            clearTimeout(markTimer.current)
            markTimer.current = setTimeout(() => {
              if (type === 'code') view.current?.dispatch({ effects: setMarks.of([]) })
            }, UNCONFIRMED_MS)
            if (!applying) void sync.edited(u.state.doc.toString())
          })
        ]
      })
    })
    view.current = v
    const unregister = registerEditor(cellId, v)
    return () => {
      unregister()
      clearTimeout(markTimer.current)
      unsubscribe()
      sync.close()
      view.current = null
      v.destroy()
    }
    // The editor is rebuilt when the cell or its type changes; text is synced below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellId, type])

  useEffect(() => {
    if (focused && view.current && !view.current.hasFocus) view.current.focus()
  }, [focused, type])

  useEffect(() => {
    view.current?.dispatch({ effects: setBaseline.of(baseline ?? null) })
  }, [baseline, cellId, type])

  // Apply marks only when they were computed for exactly this text
  useEffect(() => {
    const v = view.current
    if (!v || type !== 'code') return
    if (discipline && discipline.sourceKey !== sourceKey(v.state.doc.toString())) return
    clearTimeout(markTimer.current)
    v.dispatch({ effects: setMarks.of(discipline?.marks ?? []) })
  }, [discipline, type])

  return <div ref={host} className="editor" />
}
