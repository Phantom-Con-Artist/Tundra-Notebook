import { describe, expect, it } from 'vitest'
import { mergeNotebooks, mergeLines, type Choices, type RawNotebook } from '../src/main/services/merge-cells'

type Spec = string | [string, string, object?]
const nb = (cells: Spec[], metadata = {}): RawNotebook => ({
  nbformat: 4, nbformat_minor: 5, metadata,
  cells: cells.map((s) => { const [id, source, o] = typeof s === 'string' ? s.split('=') as [string, string] : s; return { id, cell_type: 'code', metadata: {}, source, outputs: [], execution_count: null, ...o } })
})
const run = async (base: Spec[], ours: Spec[], theirs: Spec[], choices: Choices = {}) => {
  const r = await mergeNotebooks(nb(base), nb(ours), nb(theirs), choices, mergeLines)
  return { out: r.notebook.cells.map((c) => `${c.id}=${c.source}`), conflicts: r.conflicts, cells: r.notebook.cells, notebook: r.notebook }
}

describe('merging by cell', () => {
  it('takes what only one side did', async () => {
    const r = await run(['a=1', 'b=2', 'c=3'], ['a=10', 'b=2', 'c=3'], ['a=1', 'b=2', 'c=30', 'd=4'])
    expect(r).toMatchObject({ out: ['a=10', 'b=2', 'c=30', 'd=4'], conflicts: [] })
  })
  it('keeps what both did alike', async () => expect(await run(['a=1'], ['a=2', 'n=x'], ['a=2', 'n=x'])).toMatchObject({ out: ['a=2', 'n=x'], conflicts: [] }))
  it('different lines of one cell go together', async () => {
    const base: Spec[] = [['a', 'one\ntwo\nthree\nfour\nfive']]
    const r = await run(base, [['a', 'ONE\ntwo\nthree\nfour\nfive']], [['a', 'one\ntwo\nthree\nfour\nFIVE']])
    expect(r).toMatchObject({ out: ['a=ONE\ntwo\nthree\nfour\nFIVE'], conflicts: [] })
  })
  it('the same line is for the person to choose', async () => {
    const r = await run(['a=1', 'b=2'], ['a=ours', 'b=2'], ['a=theirs', 'b=2'])
    expect(r.conflicts).toEqual([{ cellId: 'a', cellType: 'code', why: 'both', base: '1', ours: 'ours', theirs: 'theirs' }])
    for (const [pick, want] of [['ours', 'ours'], ['theirs', 'theirs'], ['both', 'ours\n\ntheirs']] as const) {
      expect(await run(['a=1'], ['a=ours'], ['a=theirs'], { a: { pick } })).toMatchObject({ out: [`a=${want}`], conflicts: [] })
    }
    expect(await run(['a=1'], ['a=ours'], ['a=theirs'], { a: { pick: 'text', text: 'mine' } })).toMatchObject({ out: ['a=mine'], conflicts: [] })
  })
  it('a deletion against an edit is for the person, against nothing it just happens', async () => {
    expect(await run(['a=1', 'b=2'], ['b=2'], ['a=1', 'b=2'])).toMatchObject({ out: ['b=2'], conflicts: [] })
    expect(await run(['a=1', 'b=2'], ['a=1', 'b=2'], ['b=2'])).toMatchObject({ out: ['b=2'], conflicts: [] })
    const gone = await run(['a=1', 'b=2'], ['b=2'], ['a=new', 'b=2'])
    expect(gone.conflicts).toMatchObject([{ cellId: 'a', why: 'deletedHere', ours: '', theirs: 'new' }])
    expect((await run(['a=1', 'b=2'], ['b=2'], ['a=new', 'b=2'], { a: { pick: 'theirs' } })).out).toEqual(['a=new', 'b=2'])
    expect((await run(['a=1', 'b=2'], ['b=2'], ['a=new', 'b=2'], { a: { pick: 'ours' } })).out).toEqual(['b=2'])
    expect((await run(['a=1'], ['a=new'], [], { a: { pick: 'theirs' } })).out).toEqual([])
    expect((await run(['a=1'], ['a=new'], [])).conflicts[0].why).toBe('deletedThere')
  })
  it('cells added in the same place by both are all kept, in order', async () => {
    expect((await run(['a=1', 'z=9'], ['a=1', 'o1=x', 'o2=x', 'z=9'], ['a=1', 't1=y', 't2=y', 'z=9'])).out).toEqual(['a=1', 'o1=x', 'o2=x', 't1=y', 't2=y', 'z=9'])
    expect((await run(['a=1'], ['o=0', 'a=1'], ['t=0', 'a=1'])).out).toEqual(['o=0', 't=0', 'a=1'])
  })
  it('follows the one side that moved cells', async () => {
    expect((await run(['a=1', 'b=2', 'c=3'], ['a=1', 'b=2', 'c=3'], ['c=3', 'a=1', 'b=2'])).out).toEqual(['c=3', 'a=1', 'b=2'])
    expect((await run(['a=1', 'b=2', 'c=3'], ['a=1', 'b=2', 'n=0', 'c=3'], ['c=3', 'a=1', 'b=2'])).out).toEqual(['c=3', 'a=1', 'b=2', 'n=0'])
    expect((await run(['a=1', 'b=2', 'c=3'], ['b=2', 'a=1', 'c=3'], ['a=1', 'b=20', 'c=3'])).out).toEqual(['b=20', 'a=1', 'c=3'])
  })
  it('the same id added on both sides with other text is a choice', async () => {
    expect((await run([], ['n=o'], ['n=t'])).conflicts).toMatchObject([{ cellId: 'n', why: 'both', base: '' }])
  })
  it('a changed kind is never mixed with text', async () => {
    const r = await run(['a=1'], [['a', 'x', { cell_type: 'markdown' }]], ['a=2'])
    expect(r.conflicts).toMatchObject([{ why: 'both' }])
    const t = await run(['a=1'], [['a', 'x', { cell_type: 'markdown' }]], ['a=2'], { a: { pick: 'theirs' } })
    expect(t.cells[0]).toMatchObject({ cell_type: 'code', source: '2' })
    const o = await run(['a=1'], [['a', '1', { cell_type: 'markdown' }]], ['a=1'])
    expect(o).toMatchObject({ conflicts: [] })
    expect(o.cells[0].cell_type).toBe('markdown')
  })
  it('tags, pictures and settings follow whoever changed them; ours when both did', async () => {
    const r = await mergeNotebooks(
      nb([['a', '1', { metadata: { tags: ['b'] } }], ['m', 't', { attachments: { p: { x: '1' } } }]], { title: 'b', k: 1 }),
      nb([['a', '1', { metadata: { tags: ['b'], own: 1 } }], ['m', 't', { attachments: { p: { x: '1' } } }]], { title: 'ours', k: 1 }),
      nb([['a', '1', { metadata: { tags: ['t'] } }], ['m', 't', { attachments: { p: { x: '2' } } }]], { title: 'theirs', k: 2, n: 3 }), {}, mergeLines)
    expect(r.notebook.cells[0].metadata).toEqual({ tags: ['t'], own: 1 })
    expect(r.notebook.cells[1].attachments).toEqual({ p: { x: '2' } })
    expect(r.notebook.metadata).toEqual({ title: 'ours', k: 2, n: 3 })
  })
  it('an id that every object has is an id like any other', async () => {
    for (const id of ['toString', 'constructor', '__proto__']) {
      expect((await run([[id, '1']], [[id, 'o']], [[id, 't']])).conflicts, id).toHaveLength(1)
      expect((await run([[id, '1']], [], [[id, 't']])).conflicts, id).toHaveLength(1)
    }
  })
  it('never loses a cell or invents one, whatever both sides did', async () => {
    let seed = 3
    const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), Math.floor((seed / 0x7fffffff) * n))
    for (let k = 0; k < 3000; k++) {
      const base = Array.from({ length: rnd(6) }, (_, i) => `b${i}=${rnd(3)}`)
      const edit = (who: string): string[] => {
        const c = [...base]
        for (let s = rnd(4); s > 0; s--) {
          const at = rnd(c.length + 1)
          const op = rnd(4)
          if (op === 0) c.splice(at, 0, `${who}${s}=${rnd(3)}`)
          else if (c.length && op === 1) c.splice(Math.min(at, c.length - 1), 1)
          else if (c.length && op === 2) { const i = Math.min(at, c.length - 1); c[i] = `${c[i].split('=')[0]}=${rnd(9)}` }
          else if (c.length > 1) { const [x] = c.splice(Math.min(at, c.length - 1), 1); c.splice(rnd(c.length + 1), 0, x) }
        }
        return c
      }
      const [o, t] = [edit('o'), edit('t')]
      const first = await run(base, o, t)
      const choices: Choices = Object.fromEntries(first.conflicts.map((c) => [c.cellId, { pick: rnd(2) ? 'ours' : 'theirs' } as const]))
      const r = await run(base, o, t, choices)
      expect(r.conflicts).toEqual([])
      const ids = r.out.map((x) => x.split('=')[0])
      expect(new Set(ids).size).toBe(ids.length)
      const has = (l: string[], id: string): string | undefined => l.find((x) => x.startsWith(`${id}=`))
      for (const id of new Set([...base, ...o, ...t].map((x) => x.split('=')[0]))) {
        const [b, oo, tt] = [has(base, id), has(o, id), has(t, id)]
        const want = choices[id] ? (choices[id].pick === 'ours' ? oo : tt) : oo === b ? tt : oo
        expect(has(r.out, id), JSON.stringify({ base, o, t, id, choices })).toBe(want)
      }
      // Merging with oneself, or with nothing new, changes nothing
      expect((await run(base, o, o)).out).toEqual(o)
      expect((await run(base, o, base)).out).toEqual(o)
      expect((await run(base, base, t)).out).toEqual(t)
    }
  }, 30_000)
})
