// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import type { CellDisciplineState, CellState, StateMark } from '@shared/discipline'
import { codeStates, explain, lookOf, outputNote, truthParts } from '@renderer/lib/cell-state'
import { marksField, setMarks, undoChange } from '@renderer/lib/state-marks'

const st = (state: CellState, over = {}): CellDisciplineState => ({ cellId: 'c', state, sourceKey: '', marks: [], ...over })

describe('state language', () => {
  it('every state has its own ring shape, a color and a sentence; only fresh has no label', () => {
    const all: CellState[] = ['fresh', 'stale', 'error', 'running', 'queued', 'not_run']
    for (const s of all) {
      expect(explain(st(s))).toMatch(/\.$/)
      expect(lookOf(st(s)).label === '').toBe(s === 'fresh')
    }
    expect(new Set(all.map((s) => lookOf(st(s)).shape)).size).toBe(all.length)
    expect(lookOf(st('queued', { queuePosition: 2 })).label).toBe('QUEUED 2')
  })
  it('counts what needs you, most urgent first, and says nothing when all is current', () => {
    expect(truthParts(['stale', 'stale', 'error', 'not_run', 'fresh', 'queued']).map((p) => p.text)).toEqual(['1 running', '1 error', '2 stale', '1 not run'])
    expect(truthParts(['fresh', 'fresh'])).toEqual([])
  })
  it('leaves out text cells and empty code', () => {
    const cells = [
      { id: 'a', cell_type: 'code', source: 'x' },
      { id: 'b', cell_type: 'code', source: ' \n' },
      { id: 'c', cell_type: 'markdown', source: '# x' }
    ]
    const snapshot = { sessionId: '', notebookId: '', states: { a: st('fresh') }, checksAvailable: true, historyAvailable: true }
    expect(codeStates(cells, snapshot)).toEqual([{ id: 'a', state: 'fresh' }])
    expect(codeStates(cells, null)).toEqual([{ id: 'a', state: 'not_run' }])
  })
  it('says where old output came from', () => {
    expect(outputNote(st('fresh'))).toBe('')
    expect(outputNote(st('stale'))).toContain('before this edit')
    expect(outputNote(st('not_run', { savedCodeMatches: false }))).toContain('different code')
  })
})

describe('marks in the editor', () => {
  const mk = (doc: string, m: StateMark): EditorState => {
    const s = EditorState.create({ doc, extensions: [marksField] })
    return s.update({ effects: setMarks.of([m]) }).state
  }
  const mark = (over: Partial<StateMark>): StateMark => ({ kind: 'changed', line: 1, endLine: 1, revertible: true, ...over })
  const apply = (s: EditorState): string => s.update({ changes: undoChange(s, s.field(marksField)[0])! }).state.doc.toString()

  it('reverts a change, even after text was typed above it', () => {
    let s = mk('a=1\nb=2\nc=3', mark({ line: 2, endLine: 2, ranSource: 'b=0' }))
    expect(apply(s)).toBe('a=1\nb=0\nc=3')
    s = s.update({ changes: { from: 0, insert: '# top\n' } }).state
    expect(apply(s)).toBe('# top\na=1\nb=0\nc=3')
  })
  it('restores removed code at the top, middle and in an empty cell', () => {
    const removed = (line: number) => mark({ kind: 'removed', line, endLine: line, ranSource: 'x=1' })
    expect(apply(mk('a', removed(0)))).toBe('x=1\na')
    expect(apply(mk('a\nb', removed(1)))).toBe('a\nx=1\nb')
    expect(apply(mk('', removed(0)))).toBe('x=1')
  })
  it('refuses to revert when a line is shared', () => {
    const s = mk('a=1; b=2', mark({ ranSource: 'b=0', revertible: false }))
    expect(undoChange(s, s.field(marksField)[0])).toBeNull()
  })
  it('survives marks beyond the document and deletion of everything', () => {
    let s = mk('a', mark({ line: 9, endLine: 12 }))
    s = s.update({ changes: { from: 0, to: 1 } }).state
    expect(s.field(marksField)[0]).toMatchObject({ from: 0, to: 0 })
  })
})
