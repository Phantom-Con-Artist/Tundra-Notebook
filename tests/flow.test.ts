import { afterAll, describe, expect, it } from 'vitest'
import { homedir } from 'os'
import { join } from 'path'
import { existsSync } from 'fs'
import type { CellLink, Sequence } from '@shared/discipline'
import { CodeAnalyzer } from '../src/main/services/code-analyzer'
import { buildSequence } from '../src/main/services/notebook-tree'
import { buildFlow, lanes, layoutBand, type FlowSource } from '../src/renderer/src/lib/flow'

const analyzer = new CodeAnalyzer({ scriptPath: join(process.cwd(), 'resources/python/analyzer.py') })
afterAll(() => analyzer.dispose())
const python = existsSync(join(homedir(), '.tundra-notebook/bridge-env/bin/python')) ? join(homedir(), '.tundra-notebook/bridge-env/bin/python') : 'python3'
const facts = async (s: string) => (await analyzer.names(python, s))!

describe('what a cell does', () => {
  it.each([
    ['import pandas as pd\nimport numpy as np', 'setup'], ['"""doc"""\nimport os\n%matplotlib inline\npd.set_option("x", 1)', 'setup'],
    ['df = pd.read_csv("a.csv")', 'load'], ['with open("x") as f:\n    t = f.read()', 'load'], ['r = requests.get(u).json()', 'load'], ['img = cv2.imread(p)', 'load'], ['ds = load_dataset("x")', 'load'],
    ['df.to_csv("out.csv")', 'save'], ['open("x", "w").write(t)', 'save'], ['plt.savefig("a.png")', 'save'], ['joblib.dump(m, "m.pkl")', 'save'], ['Path("x").write_text(t)', 'save'],
    ['def f(x):\n    return pd.read_csv(x)', 'define'], ['class A:\n    pass\nN = 3', 'define'], ['@dec\ndef f(): ...\nimport os', 'define'],
    ['m = RandomForest().fit(X, y)', 'model'], ['loss.backward()\nopt.step()', 'model'], ['p = model.predict(X)', 'model'], ['cross_val_score(m, X, y)', 'model'],
    ['plt.plot(x, y)\nplt.show()', 'show'], ['df.plot()', 'show'], ['sns.heatmap(c)', 'show'], ['df.head()', 'show'], ['print(x)', 'show'], ['df', 'show'], ['df = pd.read_csv("a")\ndf.head()', 'load'],
    ['assert x > 1', 'check'], ['for k in b:\n    assert b[k] < 3, k', 'check'],
    ['df["a"] = df.b * 2', 'work'], ['x = 1', 'work'], ['clean = df.dropna()', 'work'], ['x = [f(i) for i in y]\nprint(len(x))', 'work']
  ])('%j is %s', async (source, role) => expect((await facts(source)).role).toBe(role))
  it('knows which names are only imports', async () => {
    expect((await facts('import pandas as pd\nfrom os import path, sep as s\nx = 1')).imports).toEqual(['path', 'pd', 's'])
    expect((await facts('try:\n    import ujson as json\nexcept ImportError:\n    import json')).imports).toEqual(['json'])
    expect((await facts('import json\njson = 3')).imports).toEqual([])
  })
})

const code = (id: string, source = `${id} = 1`): FlowSource => ({ id, type: 'code', source })
const md = (id: string, source: string): FlowSource => ({ id, type: 'markdown', source })
const link = (from: string, to: string, names = [from], o: Partial<CellLink> = {}): CellLink => ({ from, to, names, certain: true, status: 'ran', ...o })
const seq = (links: CellLink[], cells: Sequence['cells'] = {}): Sequence => ({ links, missing: {}, opaque: [], cells })

describe('the picture of a notebook', () => {
  it('has a band for each heading, in order, and counts what it does not draw', () => {
    const f = buildFlow([md('h1', '# Title'), md('n', 'words'), code('a'), md('h2', 'intro\n## Load **data**'), code('b'), code('e', '  '), md('n2', 'note\nmore'), code('c')], seq([link('a', 'b'), link('b', 'c')]))
    expect(f.bands.map((b) => [b.title, b.cells.map((c) => c.id), b.notes.length, b.empty])).toEqual([['Title', ['a'], 1, 0], ['Load data', ['b', 'c'], 1, 1]])
    expect(f.bands[1].cells.map((c) => c.number)).toEqual([5, 8])
    expect(f.trunk).toMatchObject([{ from: 0, to: 1, names: ['a'] }])
    expect(f.bands[1].ins).toEqual([{ band: 0, names: ['a'] }])
  })
  it('leaves out imports, which would join everything to the first cell', () => {
    const s = seq([link('a', 'b', ['pd']), link('a', 'c', ['pd', 'cfg']), link('b', 'c')], { a: { role: 'setup', imports: ['pd'], makes: ['cfg'] } })
    const f = buildFlow([code('a'), code('b'), code('c')], s)
    expect(f.links.map((l) => [l.from, l.to, l.names])).toEqual([['a', 'c', ['cfg']], ['b', 'c', ['b']]])
    expect(f.importLinks).toBe(1)
  })
  it('a cell joined to nothing is on its own, and so is one that only imports', () => {
    const s = seq([link('a', 'b', ['pd']), link('b', 'c')], { a: { role: 'setup', imports: ['pd'], makes: [] } })
    const f = buildFlow([code('a'), code('b'), code('c'), code('z')], s)
    expect(f.bands[0].cells.map((c) => c.id)).toEqual(['b', 'c'])
    expect(f.bands[0].loose.map((c) => c.id)).toEqual(['a', 'z'])
  })
  it('names a cell by its comment, what it makes, or its first line', () => {
    const s = seq([], { b: { role: 'work', imports: [], makes: ['x', 'y', '_t'] } })
    const [a, b, c, d] = buildFlow([code('a', '# Load the **orders**\nx=1'), code('b', 'x=1\ny=2'), code('c', 'print(1)'), code('d', '%%time\n#!bash\nrun()')], s).bands[0].loose
    expect([a.label, b.label, c.label, d.label]).toEqual(['Load the **orders**', 'x, y', 'print(1)', '%%time'])
  })
  it('a long stretch splits where the fewest values cross, and never into crumbs', () => {
    const cells = Array.from({ length: 40 }, (_, i) => code(`c${i}`))
    const links = cells.slice(1).flatMap((c, i) => [link(`c${i}`, c.id), ...(i > 2 && i % 10 > 2 ? [link(`c${i - 2}`, c.id)] : [])])
    const f = buildFlow([md('h', '# All'), ...cells], seq(links))
    expect(f.bands.length).toBeGreaterThan(2)
    for (const b of f.bands) {
      expect(b.cells.length).toBeLessThanOrEqual(14)
      expect(b.cells.length).toBeGreaterThanOrEqual(4)
      expect(b.title).toMatch(/^All, cells \d+ to \d+$/)
    }
    expect(f.bands.flatMap((b) => b.cells.map((c) => c.id))).toEqual(cells.map((c) => c.id))
  })
  it('survives a notebook of nothing, of text, and of links to cells that are gone', () => {
    expect(buildFlow([], seq([])).bands).toEqual([])
    expect(buildFlow([md('a', '# x'), md('b', 'y')], seq([])).bands).toEqual([])
    expect(buildFlow([code('a')], seq([link('gone', 'a'), link('a', 'a')])).links).toEqual([])
  })
})

describe('the layout of a band', () => {
  const cells = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, number: i + 1, label: '', role: 'work' as const, makes: [] }))
  const overlaps = (r: ReturnType<typeof layoutBand>): string[] => r.nodes.flatMap((a, i) => r.nodes.slice(i + 1).filter((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).map((b) => `${a.id} ${b.id}`))
  it('puts a cell below everything it uses, inside the width, without overlaps', () => {
    let seed = 5
    const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), Math.floor((seed / 0x7fffffff) * n))
    for (let k = 0; k < 400; k++) {
      const n = 1 + rnd(14)
      const links = Array.from({ length: rnd(26) }, () => [rnd(n), rnd(n)].sort((a, b) => a - b)).filter(([a, b]) => a !== b).map(([a, b]) => link(`c${a}`, `c${b}`))
      const width = 260 + rnd(700)
      const r = layoutBand(cells(n), links, width)
      expect(r.nodes).toHaveLength(n)
      expect(overlaps(r), JSON.stringify(links.map((l) => [l.from, l.to]))).toEqual([])
      const at = new Map(r.nodes.map((x) => [x.id, x]))
      for (const x of r.nodes) {
        expect(x.x).toBeGreaterThanOrEqual(-0.5)
        expect(x.x + x.w).toBeLessThanOrEqual(width + 0.5)
        expect(x.y + x.h).toBeLessThanOrEqual(r.height)
        expect(x.w).toBeGreaterThanOrEqual(80)
      }
      for (const l of links) expect(at.get(l.from)!.y + at.get(l.from)!.h).toBeLessThan(at.get(l.to)!.y)
      for (const e of r.edges) {
        expect(e.d).not.toMatch(/NaN|undefined/)
        // A line passes between cards, never over one that is not its own
        for (const p of e.through) for (const x of r.nodes) {
          if (x.id !== e.from && x.id !== e.to) expect(p.x > x.x && p.x < x.x + x.w && p.y > x.y && p.y < x.y + x.h).toBe(false)
        }
      }
    }
  })
  it('a chain stays a straight column', () => {
    const r = layoutBand(cells(5), [0, 1, 2, 3].map((i) => link(`c${i}`, `c${i + 1}`)), 360)
    expect(new Set(r.nodes.map((n) => Math.round(n.x + n.w / 2))).size).toBe(1)
  })
  it('is the same every time', () => {
    const links = [link('c0', 'c2'), link('c1', 'c2'), link('c0', 'c3'), link('c2', 'c4')]
    expect(layoutBand(cells(5), links, 360)).toEqual(layoutBand(cells(5), links, 360))
  })
  it('one line for each pair, however many names', () => expect(layoutBand(cells(2), [link('c0', 'c1', ['a', 'b'])], 360).edges).toHaveLength(1))
})

describe('odd notebooks', () => {
  it('lines that go up are told apart too, and a heading of only marks is none', () => {
    expect(new Set(lanes([{ from: 3, to: 0 }, { from: 0, to: 3 }, { from: 1, to: 2 }], 5)).size).toBe(3)
    expect(buildFlow([md('h', '# One'), code('a'), md('x', '# **'), code('b')], seq([])).bands.map((b) => b.title)).toEqual(['One'])
  })
  it('a line that goes up, as for a moment after a move, is not drawn', () => {
    expect(buildFlow([code('a'), code('b')], seq([link('b', 'a')])).links).toEqual([])
  })
  it('cells never leave the width to the left, however narrow', () => {
    const cells = Array.from({ length: 14 }, (_, i) => ({ id: `c${i}`, number: i + 1, label: '', role: 'work' as const, makes: [] }))
    const links = cells.flatMap((_, i) => cells.slice(i + 1).map((c) => link(`c${i}`, c.id)))
    for (const width of [60, 90, 120, 200]) for (const n of layoutBand(cells, links, width).nodes) expect(n.x, String(width)).toBeGreaterThanOrEqual(-0.5)
  })
  it('imports and roles survive comprehensions, matches and plain docstrings', async () => {
    expect((await facts('import re\nx = [re for re in y]')).imports).toEqual(['re'])
    expect((await facts('import x\nmatch v:\n    case x:\n        pass')).imports).toEqual([])
    expect((await facts('"""doc"""\nd.update(o)')).role).not.toBe('setup')
    expect((await facts('"""doc"""')).role).not.toBe('setup')
    expect((await facts('class M(AutoModel.from_pretrained("x")):\n    pass')).role).toBe('define')
    expect((await facts('m = f(AutoModel.from_pretrained("x"))')).role).toBe('model')
    expect((await facts('async for x in y:\n    print(x)')).role).toBe('show')
  })
})

describe('lines in the margin', () => {
  it('have a lane each while there are lanes, short ones innermost', () => {
    expect(lanes([{ from: 0, to: 3 }, { from: 0, to: 1 }, { from: 1, to: 2 }, { from: 0, to: 2 }], 5)).toEqual([2, 0, 0, 1])
    expect(lanes([], 5)).toEqual([])
    expect(Math.max(...lanes(Array.from({ length: 40 }, (_, i) => ({ from: 0, to: i + 1 })), 5))).toBe(4)
  })
})

describe('facts reach the picture', () => {
  it('through the sequence', async () => {
    const src = { a: 'import pandas as pd', b: 'df = pd.read_csv("x")', c: 'df.plot()' }
    const cells = await Promise.all(Object.entries(src).map(async ([id, s]) => ({ id, names: await facts(s), run: null })))
    const s = buildSequence(cells)
    expect(s.cells).toMatchObject({ a: { role: 'setup', imports: ['pd'], makes: [] }, b: { role: 'load', makes: ['df'] }, c: { role: 'show' } })
    const f = buildFlow(Object.entries(src).map(([id, x]) => code(id, x)), s)
    expect(f.links.map((l) => `${l.from}${l.to}`)).toEqual(['bc'])
  })
})
