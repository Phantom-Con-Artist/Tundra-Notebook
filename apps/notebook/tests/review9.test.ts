// Review 9 (agy, 2026-12-02): stale, ghost, old value, undefined, dependencies and export marks
import { describe, expect, it } from 'vitest'
import { kernelView } from '../src/main/services/kernel-tree'
import { buildSequence, type TreeCell } from '../src/main/services/notebook-tree'
import type { NameFacts } from '../src/main/services/code-analyzer'
import { oldInputs, planFor } from '../src/shared/sequence'
import type { CellState } from '../src/shared/discipline'

const facts = (o: Partial<NameFacts>): NameFacts => ({ reads: [], maybeReads: [], writes: [], maybeWrites: [], mutations: [], builtins: [], opaque: [], ...o })
const cell = (id: string, o: Partial<NameFacts>, order?: number, ran?: Partial<NameFacts>): TreeCell => ({
  id,
  names: facts(o),
  run: order === undefined ? null : { order, names: facts(ran ?? o), done: true }
})
const held = (entries: Record<string, [string, number]>) => new Map(Object.entries(entries).map(([name, [cell, order]]) => [name, { cell, order }]))
const st = (o: Record<string, CellState>) => o
const states = (o: Record<string, CellState>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { state: v }]))

describe('kernel notes, review 9', () => {
  it('an empty cell is not a cell in another language: it says nothing and hides nothing below', () => {
    const cells = [cell('empty', {}), cell('b', { reads: ['nope'] })]
    expect(kernelView(cells, st({ empty: 'not_run', b: 'not_run' }), held({}), true).notes.b).toEqual([{ kind: 'undefined', name: 'nope', why: 'nowhere', level: 'error' }])
  })

  it('a name another cell still makes is no ghost, after a split, a merge or a second maker', () => {
    // x = 1 / y = 2 ran, then split: y now lives in a new cell
    const cells = [cell('a', { writes: ['x'] }, 1, { writes: ['x', 'y'] }), cell('new', { writes: ['y'] })]
    const v = kernelView(cells, st({ a: 'fresh', new: 'not_run' }), held({ x: ['a', 1], y: ['a', 1] }), true)
    expect(v.ghosts).toEqual([])
    expect(v.notes.a).toBeUndefined()
    // Made by a deleted cell, but the notebook still makes it
    expect(kernelView([cell('b', { writes: ['x'] })], st({ b: 'not_run' }), held({ x: ['gone', 1] }), true).ghosts).toEqual([])
  })

  it('a value from a cell that no longer makes it is a warning even on a cell that ran', () => {
    // x = 1 / x = 999 / print(x); then the second cell became y = 2 and ran again
    const cells = [cell('a', { writes: ['x'] }, 1), cell('b', { writes: ['y'] }, 4), cell('c', { reads: ['x'] }, 3)]
    expect(kernelView(cells, st({ a: 'fresh', b: 'fresh', c: 'fresh' }), held({ x: ['b', 2] }), true).notes.c).toEqual([{ kind: 'old_value', name: 'x', from: 'b', why: 'other', level: 'warning' }])
    // The same when that cell is now Markdown, or deleted: it is not among the code cells
    const gone = [cell('a', { writes: ['x'] }, 1), cell('c', { reads: ['x'] }, 3)]
    expect(kernelView(gone, st({ a: 'fresh', c: 'fresh' }), held({ x: ['b', 2] }), true).notes.c?.[0]).toMatchObject({ kind: 'old_value', level: 'warning' })
  })

  it('a value changed after this cell ran, by a cell the code cannot read, is a warning', () => {
    // exec("x = 1") / print(x); the first ran again after the second
    const cells = [cell('a', { opaque: ['exec()'] }, 3), cell('b', { reads: ['x'] }, 2)]
    expect(kernelView(cells, st({ a: 'fresh', b: 'fresh' }), held({ x: ['a', 3] }), true).notes.b).toEqual([{ kind: 'old_value', name: 'x', from: 'a', why: 'later', level: 'warning' }])
  })

  it('x = x + 1 run twice started from its own result', () => {
    const cells = [cell('a', { writes: ['x'] }, 1), { ...cell('b', { reads: ['x'], writes: ['x'] }, 3), run: { order: 3, names: facts({ reads: ['x'], writes: ['x'] }), done: true, fedBySelf: ['x'] } }]
    expect(kernelView(cells, st({ a: 'fresh', b: 'fresh' }), held({ x: ['b', 3] }), true).notes.b).toEqual([{ kind: 'old_value', name: 'x', from: 'b', why: 'rerun', level: 'warning' }])
  })

  it('del x above: the kernel no longer holds what a cell above made', () => {
    const cells = [cell('a', { writes: ['x'] }, 1), cell('d', { reads: ['x'], mutations: ['x'], deletes: ['x'] }, 2), cell('c', { reads: ['x'] })]
    expect(kernelView(cells, st({ a: 'fresh', d: 'fresh', c: 'not_run' }), held({}), true).notes.c).toEqual([{ kind: 'undefined', name: 'x', why: 'nowhere', level: 'error' }])
    // %reset -f: nothing in the code says so, but the kernel lost it after the maker ran
    const reset = [cell('a', { writes: ['x'] }, 1), cell('r', {}, 3), cell('c', { reads: ['x'] }, 2)]
    expect(kernelView(reset, st({ a: 'fresh', r: 'fresh', c: 'fresh' }), held({}), true).notes.c).toEqual([{ kind: 'undefined', name: 'x', from: 'a', why: 'gone', level: 'warning' }])
  })

  it('a name made on a branch of the same cell, and read after it, is quiet once that cell made it', () => {
    const cells = [cell('a', { maybeWrites: ['x'], reads: ['x'] }, 1)]
    expect(kernelView(cells, st({ a: 'fresh' }), held({ x: ['a', 1] }), true).notes.a).toBeUndefined()
  })

  it('a star import in the same cell may make the names it reads', () => {
    const cells = [cell('a', { opaque: ['import *'], reads: ['sin'] })]
    expect(kernelView(cells, st({ a: 'not_run' }), held({}), true).notes.a).toBeUndefined()
  })

  it('a branch not taken, or a function that sets a global called between, is no old value', () => {
    // df = [...] / if debug: df = df[:2] / print(df)
    const branch = [cell('a', { writes: ['df'] }, 1), cell('b', { maybeWrites: ['df'], writes: ['debug'] }, 2), cell('c', { reads: ['df'] })]
    expect(kernelView(branch, st({ a: 'fresh', b: 'fresh', c: 'not_run' }), held({ df: ['a', 1] }), true).notes.c).toBeUndefined()
    // def f(): global g; g = 1 / f() / print(g)
    const glob = [cell('a', { writes: ['f'], maybeWrites: ['g'] }, 1), cell('b', { reads: ['f'] }, 2), cell('c', { reads: ['g'] })]
    const v = kernelView(glob, st({ a: 'fresh', b: 'fresh', c: 'not_run' }), held({ f: ['a', 1], g: ['b', 2] }), true)
    expect(v.notes.c).toBeUndefined()
    expect(v.ghosts).toEqual([])
  })

  it('a cell that failed after binding a name starts its next run from that result', () => {
    // df = df + [4]; 1/0
    const cells = [cell('a', { writes: ['df'] }, 1), cell('b', { reads: ['df'], writes: ['df'] }, 2), cell('c', { reads: ['df'] })]
    const v = kernelView(cells, st({ a: 'fresh', b: 'error', c: 'not_run' }), held({ df: ['b', 2] }), true)
    expect(v.notes.b).toEqual([{ kind: 'old_value', name: 'df', from: 'b', why: 'self', level: 'warning' }])
    expect(v.notes.c).toEqual([{ kind: 'old_value', name: 'df', from: 'b', why: 'failed', level: 'warning' }])
  })
})

describe('links and old inputs, review 9', () => {
  it('a cell inserted above, not run, that makes what a cell below used', () => {
    const cells = [cell('a', { writes: ['x'] }, 1), cell('new', { writes: ['x'] }), cell('c', { reads: ['x'] }, 2)]
    const s = buildSequence(cells)
    const old = oldInputs(s, s.order!, states({ a: 'fresh', new: 'not_run', c: 'fresh' }))
    expect(old.get('c')?.from).toBe('new')
  })

  it('a read inside a branch or a comprehension, whose maker ran again later', () => {
    const cells = [cell('a', { writes: ['scale'] }, 3), cell('b', { maybeReads: ['scale'], writes: ['vals'] }, 2)]
    const s = buildSequence(cells)
    expect(oldInputs(s, s.order!, states({ a: 'fresh', b: 'fresh' })).has('b')).toBe(true)
  })

  it('a deleted name leaves nothing above for the cells below', () => {
    const cells = [cell('a', { writes: ['x'] }), cell('d', { reads: ['x'], mutations: ['x'], deletes: ['x'] }), cell('c', { reads: ['x'] })]
    expect(buildSequence(cells).missing.c).toEqual([{ name: 'x', definedBelow: null }])
  })

  it('a name the cell makes itself on a branch is not missing', () => {
    expect(buildSequence([cell('a', { maybeWrites: ['x'], reads: ['x'] })]).missing).toEqual({})
  })

  it('the plan runs the right maker again when the kernel has the value from another cell', () => {
    // x = 1 / y = x + 1 / x = 999; ran 1, 3, 2
    const cells = [cell('a', { writes: ['x'] }, 1), cell('b', { reads: ['x'], writes: ['y'] }, 3), cell('c', { writes: ['x'] }, 2)]
    const s = buildSequence(cells)
    const at = states({ a: 'fresh', b: 'fresh', c: 'fresh' })
    expect(oldInputs(s, s.order!, at).get('b')?.status).toBe('other')
    expect(planFor(s, s.order!, at, 'b')).toEqual(['a', 'b'])
  })
})

import { afterAll } from 'vitest'
import { join } from 'path'
import { CodeAnalyzer } from '../src/main/services/code-analyzer'

const an = new CodeAnalyzer({ scriptPath: join(process.cwd(), 'resources/python/analyzer.py'), timeoutMs: 5000 })
afterAll(() => an.dispose())
const names = async (src: string) => (await an.names('python3', src))!
const hash = async (src: string) => (await an.analyze('python3', src))?.semanticHash

describe('what the code reads and makes, review 9', () => {
  it('del: a name removed for certain, and items or attributes deleted as a change', async () => {
    expect((await names('del x')).deletes).toEqual(['x'])
    expect((await names('del x\nx = 2')).deletes).toEqual([])
    expect((await names("del d['b']")).mutations).toEqual(['d'])
    expect((await names('del obj.attr')).mutations).toEqual(['obj'])
  })

  it('a function reads its globals when called, even those the same cell writes', async () => {
    expect((await names('x = 1\ndef f():\n    return x')).deferred).toEqual(['x'])
  })

  it('cell magics: %%capture makes its name, %%timeit makes none', async () => {
    expect((await names('%%capture cap\nprint(1)')).writes).toContain('cap')
    expect((await names('%%capture --no-stderr out\nprint(1)')).writes).toContain('out')
    const t = await names('%%timeit\nx = 1 + y')
    expect(t.writes).toEqual([])
    expect(t.reads).toContain('y')
  })

  it('x = %time expression still reads what the expression reads', async () => {
    const n = await names('res = %time y + 1')
    expect(n.writes).toEqual(['res'])
    expect(n.reads).toContain('y')
  })

  it("IPython's own history names are the kernel's, like builtins", async () => {
    for (const src of ['y = _ + 10', 'y = __', 'y = _3', 'print(_i)', 'print(_oh)']) {
      const n = await names(src)
      expect(n.builtins.filter((b) => b !== 'print'), src).toHaveLength(1)
    }
    // A private name of the person's own is theirs
    expect((await names('print(_cfg)')).builtins).toEqual(['print'])
  })

  it('a cell with a magic: comments and blank lines are harmless, the magic itself is not', async () => {
    const base = await hash('%matplotlib inline\nx = 1')
    expect(base).toBeTruthy()
    expect(await hash('%matplotlib inline\nx = 1\n')).toBe(base)
    expect(await hash('%matplotlib inline\n# setup\nx = 1')).toBe(base)
    expect(await hash('%matplotlib qt\nx = 1')).not.toBe(base)
    expect(await hash('%matplotlib inline\nx = 2')).not.toBe(base)
    expect(await hash('!pip install a\nx = 1')).not.toBe(await hash('!pip install b\nx = 1'))
  })
})

import { doubts, doubtNotes } from '../src/shared/export-marks'
import { toMarkdown } from '../src/main/services/document-export'
import type { DisciplineSnapshot } from '../src/shared/discipline'
import type { NotebookCell } from '../src/shared/types'

const code = (id: string, source: string, outputs: NotebookCell['outputs'] = []): NotebookCell =>
  ({ id, cell_type: 'code', source, outputs, metadata: {}, execution_count: null }) as unknown as NotebookCell
const shown = [{ output_type: 'stream', name: 'stdout', text: '1\n' }] as NotebookCell['outputs']
const snap = (o: Partial<DisciplineSnapshot>): DisciplineSnapshot => ({ sessionId: 's', notebookId: 'n', states: {}, checksAvailable: true, historyAvailable: true, ...o })
const at = (o: Record<string, Partial<DisciplineSnapshot['states'][string]> & { state: DisciplineSnapshot['states'][string]['state'] }>) =>
  Object.fromEntries(Object.entries(o).map(([id, s]) => [id, { cellId: id, sourceKey: '', marks: [], ...s }]))

describe('what an exported cell must say, review 9', () => {
  const cells = [code('a', 'x = 10'), code('b', 'print(x)', shown), code('c', 'print(1)', shown), code('d', 'print(2)', shown), code('e', 'print(y)'), code('f', 'z = 1', shown)]
  const snapshot = snap({
    states: at({ a: { state: 'fresh' }, b: { state: 'fresh' }, c: { state: 'not_run', savedCodeMatches: false }, d: { state: 'running' }, e: { state: 'not_run' }, f: { state: 'stale' } }),
    sequence: { order: ['a', 'b', 'c', 'd', 'e', 'f'], links: [{ from: 'a', to: 'b', names: ['x'], certain: true, status: 'old' }], missing: {}, opaque: [] },
    kernel: { watching: true, held: {}, ghosts: [], notes: { e: [{ kind: 'undefined', name: 'y', why: 'nowhere', level: 'error' }] } }
  })

  it('marks old input, saved output from other code, running cells and kernel notes, as the screen does', () => {
    const d = doubts(cells, snapshot)
    expect(d.get('a')).toBeUndefined()
    expect(d.get('b')?.word).toBe('OLD INPUT')
    expect(d.get('c')).toMatchObject({ word: 'NOT RUN', say: expect.stringContaining('different code') })
    expect(d.get('d')?.word).toBe('RUNNING')
    expect(d.get('e')).toMatchObject({ word: 'UNDEFINED', say: expect.stringContaining('y') })
    expect(d.get('f')).toMatchObject({ word: 'STALE', say: expect.stringContaining('after this output') })
    // Said once, for the notes shown after an export
    expect(doubtNotes(d).join('\n')).toMatch(/old input/i)
  })

  it('a stale cell with no output says its code changed, not its output', () => {
    expect(doubts([code('a', 'x = 2')], snap({ states: at({ a: { state: 'stale' } }) })).get('a')?.say).toMatch(/after it last ran/)
  })

  it('Markdown carries the same marks, and keeps an emptied cell that still shows output', () => {
    const doc = { id: 'n', name: 'n.ipynb', filePath: null, cells: [...cells, code('g', '', shown)] } as never
    const md = toMarkdown(doc, 'f', snap({ ...snapshot, states: { ...snapshot.states, ...at({ g: { state: 'stale' } }) } })).markdown
    expect(md).toContain('OLD INPUT')
    expect(md).toContain('different code')
    expect(md.match(/STALE/g)).toHaveLength(2)
  })
})

describe('round two, review 9', () => {
  it('a function called above the cell that makes a name it reads: missing, defined below', () => {
    // def f(): return x / f() / x = 1
    const cells = [cell('a', { writes: ['f'], deferred: ['x'], maybeReads: ['x'] }), cell('b', { reads: ['f'] }), cell('c', { writes: ['x'] })]
    expect(buildSequence(cells).missing.b).toEqual([{ name: 'x', definedBelow: 'c' }])
    // Made nowhere: a name the function may never reach is not said
    expect(buildSequence(cells.slice(0, 2)).missing).toEqual({})
  })
})

describe('a figure drawn in one cell and shown in another, review 9', () => {
  const tree = async (srcs: string[], runs?: number[]) =>
    Promise.all(srcs.map(async (s, i) => {
      const n = await names(s)
      return { id: `c${i}`, names: n, run: runs ? { order: runs[i], names: n, done: true } : null } as TreeCell
    }))

  it('drawing on the axes changes the figure shown below', async () => {
    const cells = await tree(['import matplotlib.pyplot as plt', 'fig, ax = plt.subplots()', 'ax.plot([1, 2, 3])', 'display(fig)'], [1, 2, 5, 4])
    const s = buildSequence(cells)
    expect(s.links.some((l) => l.from === 'c2' && l.to === 'c3')).toBe(true)
    // The drawing cell ran again after the figure was shown: the picture is old
    expect(oldInputs(s, s.order!, states({ c0: 'fresh', c1: 'fresh', c2: 'fresh', c3: 'fresh' })).get('c3')?.from).toBe('c2')
  })

  it('df.plot() does not change df', async () => {
    const cells = await tree(['import pandas as pd', 'df = pd.DataFrame()', 'df.plot()', 'print(df)'])
    expect(buildSequence(cells).links.some((l) => l.from === 'c2' && l.to === 'c3')).toBe(false)
  })

  it('what the analyzer reads: figures made together, and names drawn on', async () => {
    expect((await names('fig, ax = plt.subplots()')).figures).toEqual([['ax', 'fig']])
    expect((await names('ax2 = fig.add_subplot(1, 2, 2)')).figures).toEqual([['ax2', 'fig']])
    expect((await names("ax.plot(x)\nax.set_title('a')\nax.get_xlim()\nfig.savefig('f.png')")).draws).toEqual(['ax'])
  })
})
