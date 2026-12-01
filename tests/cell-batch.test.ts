import { describe, expect, it } from 'vitest'
import { join } from 'path'
import type { NotebookCell } from '@shared/types'
import { cellChanges } from '../src/main/mcpServer'
import { applyBatch, BatchLog, searchCells, versionOf } from '../src/main/services/cell-batch'
import { renameInCells } from '../src/main/services/export-service'

const c = (id: string, source: string, cell_type: NotebookCell['cell_type'] = 'code'): NotebookCell => ({ id, cell_type, source, metadata: {}, execution_count: 1, outputs: [{ output_type: 'stream', name: 'stdout', text: 'o' }] })
const nb = () => [c('a', 'x = 1'), c('b', 'y = x'), c('t', '# T', 'markdown'), c('d', 'print(y)')]
const src = (cells: NotebookCell[]) => cells.map((x) => x.source)

describe('changes across cells', () => {
  it('does everything in order, against the cells as they were', () => {
    const r = applyBatch(nb(), [
      { op: 'edit', index: 0, source: 'x = 2' },
      { op: 'replace', cellId: 'b', find: 'x', with: 'x + 1' },
      { op: 'insert', cellId: 'b', source: 'new' },
      { op: 'delete', index: 2 },
      { op: 'move', cellId: 'd', place: 'before', target: { index: 0 } },
      { op: 'insert', source: 'end', cellType: 'markdown' }
    ], 'mcp:x')
    expect(src(r.cells)).toEqual(['print(y)', 'x = 2', 'y = x + 1', 'new', 'end'])
    expect(r.removed).toEqual(['t'])
    expect(r.cells[1].metadata.tundra?.lastEditedBy).toBe('mcp:x')
    expect(r.cells[1].outputs).toHaveLength(1)
  })
  it.each([
    [{ op: 'edit' as const, index: 9, source: '' }, 'no cell has that index'],
    [{ op: 'edit' as const, cellId: 'zz', source: '' }, 'no cell with that id'],
    [{ op: 'replace' as const, cellId: 'a', find: 'q', with: '' }, 'nowhere'],
    [{ op: 'replace' as const, cellId: 'd', find: '(', with: '', version: 'old' }, 'changed since you read it'],
    [{ op: 'replace' as const, cellId: 'a', find: '', with: '' }, 'empty'],
    [{ op: 'split' as const, cellId: 'a', line: 2 }, 'cannot start'],
    [{ op: 'merge' as const, cellId: 'd' }, 'no cell below'],
    [{ op: 'merge' as const, cellId: 'b' }, 'cannot be merged'],
    [{ op: 'move' as const, cellId: 'a', place: 'after' as const, target: { cellId: 'a' } }, 'next to itself']
  ])('refuses %o and leaves the notebook alone', (op, why) => {
    const before = nb()
    expect(() => applyBatch(before, [{ op: 'edit', cellId: 'a', source: 'changed' }, op], 'm')).toThrow(why)
    expect(src(before)).toEqual(src(nb()))
  })
  it('accepts the version it read', () => {
    const before = nb()
    expect(src(applyBatch(before, [{ op: 'edit', cellId: 'a', version: versionOf(before[0]), source: 'ok' }], 'm').cells)[0]).toBe('ok')
  })
  it('splits, merges and changes kind', () => {
    const r = applyBatch([c('a', 'x = 1\n\ny = 2'), c('b', 'z')], [{ op: 'split', cellId: 'a', line: 3 }, { op: 'type', cellId: 'b', cellType: 'markdown' }], 'm')
    expect(src(r.cells)).toEqual(['x = 1', 'y = 2', 'z'])
    expect(r.cells[2].outputs).toEqual([])
    expect(src(applyBatch([c('a', 'x'), c('b', 'y')], [{ op: 'merge', cellId: 'a' }], 'm').cells)).toEqual(['x\n\ny'])
  })
  it('undoes as one, and keeps what others did elsewhere', () => {
    const log = new BatchLog()
    const before = nb()
    const { cells } = applyBatch(before, [{ op: 'edit', cellId: 'a', source: 'A' }, { op: 'edit', cellId: 'b', source: 'B' }], 'm')
    const id = log.record('s', 'n', before, cells)
    const typed = cells.map((x) => (x.id === 'd' ? { ...x, source: 'typed' } : x))
    expect(src(log.undo('s', 'n', id, typed).cells)).toEqual(['x = 1', 'y = x', '# T', 'typed'])
    expect(() => log.undo('s', 'n', id, typed)).toThrow('no such change')
  })
  it('will not undo over somebody else, or across notebooks', () => {
    const log = new BatchLog()
    const before = nb()
    const { cells } = applyBatch(before, [{ op: 'edit', cellId: 'a', source: 'A' }, { op: 'delete', cellId: 'b' }], 'm')
    log.record('s', 'n', before, cells)
    expect(() => log.undo('s', 'n', undefined, cells.map((x) => (x.id === 'a' ? { ...x, source: 'mine' } : x)))).toThrow('changed since')
    expect(() => log.undo('s', 'n', undefined, [...cells, c('new', '')])).toThrow('added, removed or moved')
    expect(() => log.undo('s', 'other', undefined, cells)).toThrow('no such change')
    expect(src(log.undo('s', 'n', undefined, cells).cells)).toEqual(src(before))
  })
  it('finds text by cell and line', () => {
    expect(searchCells(nb(), 'Y', false).map((h) => [h.cell, h.line])).toEqual([[2, 1], [4, 1]])
    expect(searchCells(nb(), 'T', true, 'markdown')).toHaveLength(1)
    expect(searchCells(nb(), '(((', true)).toEqual([])
  })
  it('says what changed, and one move as one', () => {
    const b = nb()
    expect(cellChanges(b, [b[3], b[0], b[1], b[2]]).map((x) => `${x.kind} ${x.cellId}`)).toEqual(['moved d'])
    expect(cellChanges(b, [b[0], { ...b[1], source: 'q' }, c('n', 'n')]).map((x) => `${x.kind} ${x.cellId}`)).toEqual(['changed b', 'added n', 'removed t', 'removed d'])
  })
})

describe('renaming by scope', () => {
  const go = async (cells: string[], from = 'old', to = 'fresh') => {
    const r = await renameInCells('python3', join(process.cwd(), 'resources/python/analyzer.py'), cells.map((source, i) => ({ id: `${i}`, number: i + 1, source })), from, to)
    const now = [...cells]
    for (const x of r.cells) now[Number(x.id)] = x.source
    return { now, problems: r.problems, notes: r.notes }
  }
  it.each([
    ['uses and writes', ['old = 1', 'print(old + 1)'], ['fresh = 1', 'print(fresh + 1)']],
    ['inside functions', ['def f():\n    return old'], ['def f():\n    return fresh']],
    ['not parameters or locals', ['def f(old):\n    return old', 'def g():\n    old = 2\n    return old'], null],
    ['not attributes, keywords or text', ['x.old = f(old=old)  # old', '"old"'], ['x.old = f(old=fresh)  # old', '"old"']],
    ['functions and calls', ['def old():\n    return 1', 'old()'], ['def fresh():\n    return 1', 'fresh()']],
    ['classes', ['class old(Base):\n    pass', 'old()'], ['class fresh(Base):\n    pass', 'fresh()']],
    ['import aliases', ['import numpy as old', 'old.array'], ['import numpy as fresh', 'fresh.array']],
    ['imports without an alias', ['from m import old', 'old()'], ['from m import old as fresh', 'fresh()']],
    ['global statements', ['def f():\n    global old\n    old = 1'], ['def f():\n    global fresh\n    fresh = 1']],
    ['comprehensions that bind it', ['[old for old in old]'], ['[old for old in fresh]']],
    ['defaults and decorators', ['@old\ndef f(a=old):\n    old = a\n    return old'], ['@fresh\ndef f(a=fresh):\n    old = a\n    return old']],
    ['f-strings and wide characters', ['é = f"ü{old}" + old'], ['é = f"ü{fresh}" + fresh']],
    ['lines with magics beside it', ['%matplotlib inline\nold = 1\n!ls'], ['%matplotlib inline\nfresh = 1\n!ls']],
    ['longer names', ['older = old_ = old'], ['older = old_ = fresh']]
  ])('%s', async (_n, cells, want) => {
    const r = await go(cells as string[])
    expect(r.problems).toEqual([])
    expect(r.now).toEqual(want ?? cells)
  })
  it.each([
    ['a name in use', ['old = 1', 'fresh = 2'], 'already uses'],
    ['a cell that does not parse', ['old = 1', 'old = ('], 'does not parse'],
    ['another language', ['old = 1', '%%bash\necho old'], 'not Python'],
    ['a dotted import', ['import old.sub'], 'cannot be renamed'],
    ['a magic that uses it', ['%time old'], 'magic'],
    ['a class with its own', ['old = 1\nclass A:\n    old = 2'], 'has its own']
  ])('refuses %s', async (_n, cells, why) => expect((await go(cells as string[])).problems.join()).toContain(why))
  it('refuses names that are not names', async () => {
    for (const to of ['1x', 'class', 'a b', '', 'old', 'print']) expect((await go(['old = 1'], 'old', to)).problems.length).toBeGreaterThan(0)
  })
  it('says when text mentions it', async () => expect((await go(['old = 1', 'df.query("@old > 1")'])).notes[0]).toContain('cell 2'))
})
