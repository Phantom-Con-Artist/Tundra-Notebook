import { describe, expect, it, vi } from 'vitest'
import { describeNotebook } from '../src/main/mcpServer'
import { SessionManager } from '../src/main/services/session-manager'
vi.mock('electron', () => ({ BrowserWindow: class {} }))
import { kernelView } from '../src/main/services/kernel-tree'
import type { NameFacts } from '../src/main/services/code-analyzer'
import type { TreeCell } from '../src/main/services/notebook-tree'

const facts = (o: Partial<NameFacts>): NameFacts => ({ reads: [], maybeReads: [], writes: [], maybeWrites: [], mutations: [], builtins: [], opaque: [], ...o })
const cell = (id: string, o: Partial<NameFacts>): TreeCell => ({ id, names: facts(o), run: null })
const held = (entries: Record<string, string>) => new Map(Object.entries(entries).map(([name, cell], i) => [name, { cell, order: i + 1 }]))
const fresh = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, 'fresh' as const]))

describe('what the kernel holds, against the notebook', () => {
  it('df = df.dropna(), changed after it ran, would start from its own result', () => {
    const cells = [cell('load', { writes: ['df'] }), cell('clean', { reads: ['df'], writes: ['df'] }), cell('plot', { reads: ['df'], builtins: ['print'] })]
    // Ran once, as it should: nothing to say
    expect(kernelView(cells, fresh('load', 'clean', 'plot'), held({ df: 'clean' }), true).notes).toEqual({})
    const v = kernelView(cells, { ...fresh('load', 'plot'), clean: 'stale' }, held({ df: 'clean' }), true)
    expect(v.notes.clean).toEqual([{ kind: 'old_value', name: 'df', from: 'clean', why: 'self', level: 'warning' }])
    // Below, the kernel's df is from clean as it was, not as it reads now
    expect(v.notes.plot).toEqual([{ kind: 'old_value', name: 'df', from: 'clean', why: 'older', level: 'warning' }])
  })

  it('a value from another cell, or from an older version of the right one', () => {
    const cells = [cell('a', { writes: ['x'] }), cell('b', { writes: ['x'] }), cell('c', { reads: ['x'] })]
    expect(kernelView(cells, { ...fresh('a', 'b'), c: 'not_run' }, held({ x: 'a' }), true).notes.c).toEqual([{ kind: 'old_value', name: 'x', from: 'a', why: 'other', level: 'warning' }])
    // Already ran as it should: said, but quietly
    expect(kernelView(cells, fresh('a', 'b', 'c'), held({ x: 'a' }), true).notes.c).toEqual([{ kind: 'old_value', name: 'x', from: 'a', why: 'other', level: 'info' }])
    const stale = { ...fresh('a', 'c'), b: 'stale' as const }
    expect(kernelView(cells, stale, held({ x: 'b' }), true).notes.c).toEqual([{ kind: 'old_value', name: 'x', from: 'b', why: 'older', level: 'warning' }])
  })

  it('ghosts: deleted cells and code edited away', () => {
    const cells = [cell('a', { writes: ['x'] }), cell('b', { reads: ['cfg', 'x'] })]
    const v = kernelView(cells, fresh('a', 'b'), held({ x: 'a', cfg: 'gone', tmp: 'a' }), true)
    expect(v.ghosts).toEqual([{ name: 'cfg', from: 'gone', why: 'deleted' }, { name: 'tmp', from: 'a', why: 'edited' }])
    expect(v.notes.a).toEqual([{ kind: 'ghost', name: 'tmp', why: 'edited', level: 'warning' }])
    // b reads cfg, which nothing above makes: it works now, only because the kernel still holds it
    expect(v.notes.b).toEqual([{ kind: 'undefined', name: 'cfg', from: 'gone', why: 'held', level: 'warning' }])
  })

  it('a name nothing makes and the kernel lacks fails for certain, but only when the kernel was watched', () => {
    const cells = [cell('a', { reads: ['nope', 'len'], builtins: ['len'] })]
    expect(kernelView(cells, fresh('a'), held({}), true).notes.a).toEqual([{ kind: 'undefined', name: 'nope', why: 'nowhere', level: 'error' }])
    expect(kernelView(cells, fresh('a'), held({}), false).notes.a).toBeUndefined()
  })

  it('stays quiet where the code cannot be read for certain', () => {
    // A star import or exec may make any name, and a cell in another language says nothing
    const cells = [cell('a', { opaque: ['import *'] }), cell('b', { reads: ['anything'] }), { id: 'c', names: null, run: null }]
    const v = kernelView(cells, fresh('a', 'b'), held({ made: 'a', other: 'c' }), true)
    expect(v.notes).toEqual({})
    expect(v.ghosts).toEqual([])
  })

  it('a name the cell itself makes on a branch is never certain to be missing', () => {
    // try: from x import f / except: def f(): ... ; then f() in the same cell
    const cells = [cell('a', { maybeWrites: ['f'], reads: ['f'] })]
    expect(kernelView(cells, { a: 'not_run' }, held({}), true).notes.a).toEqual([{ kind: 'undefined', name: 'f', why: 'nowhere', level: 'warning' }])
  })

  it('a change in place does not make a cell the provider', () => {
    // df['a'] = 1 changes df; the kernel still says cell a made it, and that is right
    const cells = [cell('a', { writes: ['df'] }), cell('b', { reads: ['df'], mutations: ['df'] }), cell('c', { reads: ['df'] })]
    expect(kernelView(cells, { a: 'fresh', b: 'fresh', c: 'not_run' }, held({ df: 'a' }), true).notes).toEqual({})
  })

  it('a name only read in a branch, or written maybe, is not news', () => {
    const cells = [cell('a', { maybeWrites: ['x'] }), cell('b', { maybeReads: ['y'], reads: ['x'] })]
    expect(kernelView(cells, fresh('a', 'b'), held({ x: 'a' }), true).notes).toEqual({})
  })
})

describe('agents are told', () => {
  it('each cell’s notes, and the names only the kernel holds', () => {
    const sessions = new SessionManager({ autosaveDelayMs: 0 })
    const sess = sessions.getActiveSession()
    const a = sess.store.insertCell(0, 'code', 'df = load()')
    const b = sess.store.insertCell(1, 'code', 'df = df.dropna()')
    const said = describeNotebook(sess, {
      sessionId: sess.sessionId,
      notebookId: 'n',
      states: {},
      checksAvailable: true,
      historyAvailable: true,
      kernel: { watching: true, held: {}, notes: { [b.id]: [{ kind: 'old_value', name: 'df', from: b.id, why: 'self', level: 'warning' }] }, ghosts: [{ name: 'cfg', from: 'gone', why: 'deleted' }, { name: 'tmp', from: a.id, why: 'edited' }] }
    })
    expect(said).toContain("warning: df is now this cell's own result, so the changed code would start from that.")
    expect(said).toContain('The kernel holds names no cell makes now; running from the top would not make them: cfg (from a deleted cell), tmp (from an earlier version of cell 1)')
    sessions.disposeAll()
  })
})
