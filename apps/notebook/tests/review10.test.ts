// Review 10 (agy on the review 9 fixes, 2026-12-02): rules, analyzer facts, and what is said
import { afterAll, describe, expect, it } from 'vitest'
import { join } from 'path'
import { kernelView } from '../src/main/services/kernel-tree'
import { buildSequence, type TreeCell } from '../src/main/services/notebook-tree'
import { CodeAnalyzer, type NameFacts } from '../src/main/services/code-analyzer'
import { oldInputs, planFor } from '../src/shared/sequence'
import type { CellState } from '../src/shared/discipline'

const facts = (o: Partial<NameFacts>): NameFacts => ({ reads: [], maybeReads: [], writes: [], maybeWrites: [], mutations: [], builtins: [], opaque: [], ...o })
const cell = (id: string, o: Partial<NameFacts>, order?: number, extra: Partial<NonNullable<TreeCell['run']>> = {}): TreeCell => ({
  id,
  names: facts(o),
  run: order === undefined ? null : { order, names: facts(o), done: true, ...extra }
})
const held = (entries: Record<string, [string, number]>) => new Map(Object.entries(entries).map(([name, [cell, order]]) => [name, { cell, order }]))
const st = (o: Record<string, CellState>) => o
const states = (o: Record<string, CellState>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { state: v }]))

const an = new CodeAnalyzer({ scriptPath: join(process.cwd(), 'resources/python/analyzer.py'), timeoutMs: 5000 })
afterAll(() => an.dispose())
const names = async (src: string) => (await an.names('python3', src))!
const tree = async (srcs: string[], runs?: number[]) =>
  Promise.all(srcs.map(async (s, i) => {
    const n = await names(s)
    return { id: `c${i}`, names: n, run: runs ? { order: runs[i], names: n, done: true } : null } as TreeCell
  }))

describe('kernel notes, review 10', () => {
  it('a cell that read a value compounded by a rerun above is told so', () => {
    // x = 1 / x = x + 1 (run twice) / print(x)
    const cells = [cell('a', { writes: ['x'] }, 1), cell('b', { reads: ['x'], writes: ['x'] }, 3, { fedBySelf: ['x'] }), cell('c', { reads: ['x'] }, 4)]
    expect(kernelView(cells, st({ a: 'fresh', b: 'fresh', c: 'fresh' }), held({ x: ['b', 3] }), true).notes.c).toEqual([{ kind: 'old_value', name: 'x', from: 'b', why: 'compounded', level: 'warning' }])
  })

  it('a name only changed in place, made by a deleted cell, is a ghost', () => {
    const cells = [cell('b', { maybeReads: ['items'], mutations: ['items'], reads: ['flag'], writes: ['flag'] }, 2)]
    expect(kernelView(cells, st({ b: 'fresh' }), held({ items: ['gone', 1] }), true).ghosts).toEqual([{ name: 'items', from: 'gone', why: 'deleted' }])
  })

  it('del at the bottom does not make the cells above that used it undefined', () => {
    const cells = [cell('a', { writes: ['big'] }, 1), cell('b', { reads: ['big'] }, 2), cell('c', { reads: ['big'], mutations: ['big'], deletes: ['big'] }, 3)]
    const v = kernelView(cells, st({ a: 'fresh', b: 'fresh', c: 'fresh' }), held({}), true, new Map([['big', { cell: 'c', order: 3 }]]))
    expect(v.notes).toEqual({})
  })

  it('a cell that makes and uses a name on its own branches is quiet after a cell below rebinds it', () => {
    const cells = [cell('a', { maybeWrites: ['df'], reads: ['df'] }, 1), cell('b', { reads: ['df'], writes: ['df'] }, 2)]
    expect(kernelView(cells, st({ a: 'fresh', b: 'fresh' }), held({ df: ['b', 2] }), true).notes.a).toBeUndefined()
  })

  it('a maker run again above a cell that shadows it is not a change after this cell ran', () => {
    // import numpy as np / import numpy as np / np.zeros(3); then the first ran again
    const cells = [cell('a', { writes: ['np'] }, 4), cell('b', { writes: ['np'] }, 2), cell('c', { reads: ['np'] }, 3)]
    const n = kernelView(cells, st({ a: 'fresh', b: 'fresh', c: 'fresh' }), held({ np: ['a', 4] }), true).notes.c
    expect(n?.every((x) => x.level === 'info')).toBe(true)
  })

  it('a maker changed but not run again: a name it now makes is not one the kernel lost', () => {
    const cells = [{ ...cell('a', { writes: ['a', 'b'] }), run: { order: 1, names: facts({ writes: ['a'] }), done: true } }, cell('c', { reads: ['b'] })]
    expect(kernelView(cells, st({ a: 'stale', c: 'not_run' }), held({ a: ['a', 1] }), true).notes.c?.some((n) => n.why === 'gone')).toBeFalsy()
  })

  it('a branch not taken is no excuse when the value came from a cell that changed since', () => {
    const cells = [cell('a', { writes: ['y'] }, 1), cell('b', { maybeWrites: ['x'] }, 2), cell('c', { reads: ['x'] })]
    expect(kernelView(cells, st({ a: 'stale', b: 'fresh', c: 'not_run' }), held({ x: ['a', 1] }), true).notes.c?.[0]).toMatchObject({ kind: 'old_value', level: 'warning' })
  })
})

describe('links and plans, review 10', () => {
  it('a read inside a comprehension or loop is out of date when its maker is stale', () => {
    const cells = [cell('a', { writes: ['scale'] }, 1), cell('b', { maybeReads: ['scale'], writes: ['vals'] }, 2), cell('c', { reads: ['vals'] }, 3)]
    const s = buildSequence(cells)
    const at = states({ a: 'stale', b: 'fresh', c: 'fresh' })
    const old = oldInputs(s, s.order!, at)
    expect([old.has('b'), old.has('c')]).toEqual([true, true])
    expect(planFor(s, s.order!, at, 'c')).toEqual(['a', 'b', 'c'])
  })

  it('the plan runs every right maker again, also for a cell that is not fresh', () => {
    // x = 1 / y = x + 1 (edited) / x = 999; ran 1, 3, 2
    const a = [cell('a', { writes: ['x'] }, 1), cell('b', { reads: ['x'], writes: ['y'] }, 3), cell('c', { writes: ['x'] }, 2)]
    const sa = buildSequence(a)
    expect(planFor(sa, sa.order!, states({ a: 'fresh', b: 'stale', c: 'fresh' }), 'b')).toEqual(['a', 'b'])
    // x = 1 / y = 2 / print(x, y) / x = 9; y = 9 — ran 1, 2, 4, 3
    const b = [cell('a', { writes: ['x'] }, 1), cell('b', { writes: ['y'] }, 2), cell('c', { reads: ['x', 'y'] }, 4), cell('d', { writes: ['x', 'y'] }, 3)]
    const sb = buildSequence(b)
    expect(planFor(sb, sb.order!, states({ a: 'fresh', b: 'fresh', c: 'fresh', d: 'fresh' }), 'c')).toEqual(['a', 'b', 'c'])
  })

  it('a cell that only uses the import of a cell with functions does not depend on their globals', async () => {
    const cells = await tree(['import numpy as np\nRATE = 0.05\ndef price(x):\n    return x * (1 + RATE)', 'RATE = 0.10', 'arr = np.arange(5)', 'price(3)'], [1, 4, 3, 5])
    const s = buildSequence(cells)
    expect(s.links.some((l) => l.from === 'c1' && l.to === 'c2')).toBe(false)
    expect(s.links.some((l) => l.from === 'c1' && l.to === 'c3')).toBe(true)
  })

  it('two figures that reuse the name ax are two drawings', async () => {
    const cells = await tree(['import matplotlib.pyplot as plt\nfig1, ax = plt.subplots()\nax.plot([1, 2])', 'fig2, ax = plt.subplots()\nax.plot([3, 4])', "fig1.savefig('a.png')"], [1, 4, 3])
    expect(buildSequence(cells).links.some((l) => l.from === 'c1' && l.to === 'c2')).toBe(false)
  })

  it('ax rebound by seaborn is no longer part of the figure', async () => {
    const cells = await tree(['fig, ax = plt.subplots()\nax.plot([1, 2])', "ax = sns.scatterplot(data=df, x='a', y='b')\nax.set_title('s')", "fig.savefig('a.png')"])
    expect(buildSequence(cells).links.some((l) => l.from === 'c1' && l.to === 'c2' && l.names.includes('fig'))).toBe(false)
  })

  it('drawing through axes[0], ax= and fig.subplots() changes the figure', async () => {
    for (const [make, draw] of [['fig, axes = plt.subplots(1, 2)', 'axes[0].plot([1, 2, 3])'], ['fig, ax = plt.subplots()', 'sns.histplot([1, 2], ax=ax)'], ['fig = plt.figure()\nax = fig.subplots()', 'ax.plot([1])']]) {
      const cells = await tree([`import matplotlib.pyplot as plt\n${make}`, draw, 'fig'], [1, 4, 3])
      const s = buildSequence(cells)
      expect(oldInputs(s, s.order!, states({ c0: 'fresh', c1: 'fresh', c2: 'fresh' })).get('c2')?.from, draw).toBe('c1')
    }
  })
})

describe('what the analyzer reads, review 10', () => {
  it('magics keep their reads in every common form', async () => {
    for (const src of ['y = %time sum(a)  # check', '%timeit b = sum(a)', '%timeit -n100 sum(a)', 'y = %time sum(a);']) {
      expect((await names(src)).reads, src).toContain('a')
    }
    expect((await names('%%capture cap  # silence\nprint(1)')).writes).toEqual(['cap'])
    const t = await names('%%timeit x = list(range(1000))\nsum(x)')
    expect([t.reads.includes('x'), t.writes]).toEqual([false, []])
    expect((await names('%%timeit\nimport math\nmath.sqrt(2)')).imports).toEqual([])
  })

  it('for x in ...: / del x removes what the cell made', async () => {
    const n = await names('items = [1, 2, 3]\nfor x in items:\n    y = x * 2\ndel x')
    expect([n.deletes, n.maybeWrites, n.reads.includes('x')]).toEqual([['x'], ['y'], false])
  })

  it("the person's own dunder names are theirs", async () => {
    expect((await names('print(__version__)')).builtins).toEqual(['print'])
  })

  it('accumulation is told apart from an idempotent rebinding', async () => {
    expect((await names('x = x + 1')).accumulates).toEqual(['x'])
    expect((await names('for i in range(5):\n    total += i')).accumulates).toEqual(['total'])
    expect((await names('lst = lst + [1]')).accumulates).toEqual(['lst'])
    expect((await names('df = df.dropna()')).accumulates).toEqual([])
    expect((await names('model = model.fit(X, y)')).accumulates).toEqual([])
  })

  it('a comment after a magic is harmless; a change to a cell magic is marked on its line', async () => {
    const h = async (src: string) => (await an.analyze('python3', src))!.semanticHash
    expect(await h('%time x = sum(range(1000))  # fast')).toBe(await h('%time x = sum(range(1000))'))
    const [a, b] = await Promise.all([an.analyze('python3', '%%timeit -n 10\nx = 1'), an.analyze('python3', '%%timeit -n 100\nx = 1')])
    expect(a!.semanticHash).not.toBe(b!.semanticHash)
    expect(a!.statements[0]).toMatchObject({ line: 1 })
  })
})

import { doubts, doubtNotes, savedNote } from '../src/shared/export-marks'
import { toMarkdown } from '../src/main/services/document-export'
import type { DisciplineSnapshot } from '../src/shared/discipline'
import type { NotebookCell } from '../src/shared/types'

const code = (id: string, source: string, outputs: NotebookCell['outputs'] = []): NotebookCell =>
  ({ id, cell_type: 'code', source, outputs, metadata: {}, execution_count: null }) as unknown as NotebookCell
const shown = [{ output_type: 'stream', name: 'stdout', text: '1\n' }] as NotebookCell['outputs']
const snap = (o: Partial<DisciplineSnapshot>): DisciplineSnapshot => ({ sessionId: 's', notebookId: 'n', states: {}, checksAvailable: true, historyAvailable: true, ...o })
type S = DisciplineSnapshot['states'][string]
const at = (o: Record<string, Partial<S> & { state: S['state'] }>) => Object.fromEntries(Object.entries(o).map(([id, s]) => [id, { cellId: id, sourceKey: '', marks: [], ...s }]))

describe('what is said, review 10', () => {
  it('UPDATED holds when the updating run was superseded, even if that cell is fresh again', () => {
    const cells = [code('a', 'h = display(1, display_id=True)', shown), code('b', 'print("done")')]
    expect(doubts(cells, snap({ states: at({ a: { state: 'fresh', outputFrom: 'b', outputSuperseded: true }, b: { state: 'fresh' } }) })).get('a')?.word).toBe('UPDATED')
  })

  it('UPDATED holds when the updating cell has an old input', () => {
    const cells = [code('x', 'x = 2'), code('a', 'h = display(1, display_id=True)', shown), code('b', 'h.update(x)')]
    const s = snap({
      states: at({ x: { state: 'fresh' }, a: { state: 'fresh', outputFrom: 'b' }, b: { state: 'fresh' } }),
      sequence: { order: ['x', 'a', 'b'], links: [{ from: 'x', to: 'b', names: ['x'], certain: true, status: 'old' }], missing: {}, opaque: [] }
    })
    expect(doubts(cells, s).get('a')?.word).toBe('UPDATED')
  })

  it('a name that would fail outranks UPDATED', () => {
    const cells = [code('a', 'h = display(x, display_id=True)', shown), code('b', 'h.update(2)')]
    const s = snap({
      states: at({ a: { state: 'fresh', outputFrom: 'b', outputSuperseded: true }, b: { state: 'fresh' } }),
      kernel: { watching: true, held: {}, ghosts: [], notes: { a: [{ kind: 'undefined', name: 'x', why: 'nowhere', level: 'error' }] } }
    })
    expect(doubts(cells, s).get('a')).toMatchObject({ word: 'UNDEFINED', level: 'error' })
  })

  it('a never-run notebook is not marked cell by cell; saved output from other code is', () => {
    const cells = [code('a', 'print(1)', shown), code('b', 'print(2)', shown)]
    const s = snap({ states: at({ a: { state: 'not_run', savedCodeMatches: true }, b: { state: 'not_run', savedCodeMatches: false } }) })
    const d = doubts(cells, s)
    expect([d.has('a'), d.get('b')?.word]).toEqual([false, 'NOT RUN'])
    expect(savedNote(cells, s)).toMatch(/1 cell shows saved output from an earlier session/)
    expect(doubtNotes(d)).toEqual([expect.stringContaining('different code')])
  })

  it('a failed cell whose code changed says so', () => {
    const cells = [code('a', '1 / (x + 1)', [{ output_type: 'error', ename: 'ZeroDivisionError', evalue: '', traceback: [] }] as NotebookCell['outputs'])]
    expect(doubts(cells, snap({ states: at({ a: { state: 'error', edited: true } }) })).get('a')?.say).toMatch(/code changed since/)
  })

  it('an empty cell that left names in the kernel is said', () => {
    const s = snap({ states: at({ a: { state: 'not_run' } }), kernel: { watching: true, held: {}, ghosts: [], notes: { a: [{ kind: 'ghost', name: 'x', why: 'edited', level: 'warning' }] } } })
    expect(doubts([code('a', '')], s).get('a')?.word).toBe('GHOST')
  })

  it('Markdown notes stay text on one line', () => {
    const cells = [code('a', '_a_ = 2'), code('b', 'print(_a_)', shown)]
    const s = snap({ states: at({ a: { state: 'fresh' }, b: { state: 'fresh' } }), sequence: { order: ['a', 'b'], links: [{ from: 'a', to: 'b', names: ['_a_'], certain: true, status: 'old' }], missing: {}, opaque: [] } })
    expect(toMarkdown({ id: 'n', name: 'n', filePath: null, cells } as never, 'f', s).markdown).toContain('\\_a\\_ changed')
  })
})

import { rebaseEdit } from '../src/shared/rebase-edit'

describe('typing into a cell an agent just changed, review 10', () => {
  it("keeps the agent's edit and puts the keystroke where it was typed", () => {
    expect(rebaseEdit('lr = 0.1\nepochs = 5', 'lr = 0.1\nepochs = 50', 'lr = 0.01\nepochs = 5')).toBe('lr = 0.01\nepochs = 50')
  })
  it('refuses when the place is gone or not unique', () => {
    expect(rebaseEdit('x = 1', 'x = 10', 'y = 2')).toBeNull()
    expect(rebaseEdit('a\na', 'a\nab', 'a\na\na\na')).toBeNull()
  })
  it('is plain when nothing else changed', () => {
    expect(rebaseEdit('x = 1', 'x = 2', 'x = 1')).toBe('x = 2')
  })
})

import { freshWord } from '../src/shared/export-marks'

describe('the quick word for views that update during a run', () => {
  it('is the word doubts() gives a fresh cell', () => {
    const cells = [code('x', 'x = 2'), code('a', 'h = display(1)', shown), code('b', 'h.update(x)'), code('c', 'print(y)', shown)]
    const s = snap({
      states: at({ x: { state: 'fresh' }, a: { state: 'fresh', outputFrom: 'b', outputSuperseded: true }, b: { state: 'fresh' }, c: { state: 'fresh' } }),
      sequence: { order: ['x', 'a', 'b', 'c'], links: [{ from: 'x', to: 'b', names: ['x'], certain: true, status: 'old' }], missing: {}, opaque: [] },
      kernel: { watching: true, held: {}, ghosts: [], notes: { c: [{ kind: 'undefined', name: 'y', why: 'nowhere', level: 'error' }] } }
    })
    const old = oldInputs(s.sequence!, s.sequence!.order!, s.states)
    const full = doubts(cells, s)
    for (const c of cells) expect(freshWord(s, c.id, old, c.outputs.length > 0)?.word, c.id).toBe(full.get(c.id)?.word)
  })
})

import { buildScript } from '../src/main/services/export-service'

describe('the Python export, review 10', () => {
  const script = join(process.cwd(), 'resources/python/analyzer.py')
  const run = (cells: NotebookCell[], s: DisciplineSnapshot | null) => buildScript({ doc: { id: 'n', name: 'n.ipynb', filePath: null, cells } as never, snapshot: s, pythonPath: 'python3', scriptPath: script })

  it('a mark on a cell of only imports is kept in the file', async () => {
    const cells = [code('a', 'import math, os'), code('b', 'print(math.pi)')]
    const r = await run(cells, snap({ states: at({ a: { state: 'stale' }, b: { state: 'fresh' } }) }))
    expect(r.script).toContain('STALE')
  })

  it('%timeit lines stay out of the script', async () => {
    const r = await run([code('a', 'def f(x):\n    return x + 1\nres = %timeit -o f(1)\n%timeit f(2)')], null)
    expect(r.script).not.toMatch(/^\(f\(2\)\)/m)
    expect(r.script).toMatch(/res = None/)
  })
})
