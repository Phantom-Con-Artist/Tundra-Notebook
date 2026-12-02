import { afterEach, describe, expect, it } from 'vitest'
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NotebookStore } from '../src/main/notebookStore'
import { PersistenceService } from '../src/main/services/persistence-service'
import { RunLedger } from '../src/main/services/run-ledger'

const cleanup: Array<() => void> = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})
function db(path = ':memory:'): PersistenceService {
  const p = new PersistenceService(path)
  cleanup.push(() => p.close())
  return p
}
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'tundra-s1-'))
  cleanup.push(() => rmSync(d, { recursive: true, force: true }))
  return d
}
let n = 0
const run = (over = {}): Parameters<RunLedger['begin']>[0] => ({
  runId: `r${++n}`,
  notebookId: 'nb',
  sessionId: 's',
  cellId: 'c',
  kernelLifeId: 'k',
  code: 'x = 1',
  author: 'user',
  ...over
})
const out = (text: string) => [{ output_type: 'stream' as const, name: 'stdout' as const, text }]

describe('RunLedger', () => {
  it('records a run with the exact code and outputs', () => {
    const l = new RunLedger(db().getDatabase())
    const r = run()
    l.begin(r)
    expect(l.listCellRuns('nb', 'c')[0]).toMatchObject({ status: 'running', code: 'x = 1' })
    l.finish(r.runId, { status: 'ok', durationMs: 5, outputs: out('hi') })
    const [rec] = l.listCellRuns('nb', 'c')
    expect(rec).toMatchObject({ status: 'ok', durationMs: 5, author: 'user', kernelLifeId: 'k' })
    expect(JSON.parse(l.getContent(rec.outputHash!)!)).toEqual(out('hi'))
  })

  it('stores identical content once and never rewrites an ending', () => {
    const p = db()
    const l = new RunLedger(p.getDatabase())
    const a = run()
    l.begin(a)
    l.begin(run())
    const count = p.getDatabase().prepare('SELECT COUNT(*) AS n FROM ledger_content').get() as { n: number }
    expect(count.n).toBe(1)
    l.finish(a.runId, { status: 'ok' })
    l.finish(a.runId, { status: 'lost' })
    expect(l.listCellRuns('nb', 'c').find((r) => r.runId === a.runId)!.status).toBe('ok')
  })

  it('prunes oldest first and keeps content newer runs share', () => {
    const l = new RunLedger(db().getDatabase())
    const big = 'a'.repeat(1000)
    for (const code of [big, 'b'.repeat(1000), big]) {
      const r = run({ code })
      l.begin(r)
      l.finish(r.runId, { status: 'ok' })
    }
    l.prune(1500)
    const left = l.listCellRuns('nb', 'c')
    expect(left.map((r) => r.code)).toEqual([big])
  })

  it('clear removes history', () => {
    const l = new RunLedger(db().getDatabase())
    l.begin(run())
    l.clear()
    expect(l.listCellRuns('nb', 'c')).toEqual([])
  })

  it('marks runs cut off by a crash as lost on startup', () => {
    const path = join(dir(), 't.db')
    const first = new PersistenceService(path)
    new RunLedger(first.getDatabase()).begin(run())
    first.close()
    expect(new RunLedger(db(path).getDatabase()).listCellRuns('nb', 'c')[0].status).toBe('lost')
  })

  it('never throws when the database is gone', () => {
    const p = new PersistenceService(':memory:')
    const l = new RunLedger(p.getDatabase())
    expect(l.healthy).toBe(true)
    p.close()
    expect(() => l.begin(run())).not.toThrow()
    expect(() => l.finish('x', { status: 'ok' })).not.toThrow()
    expect(l.healthy).toBe(false)
    expect(l.listCellRuns('nb', 'c')).toEqual([])
  })
})

describe('Notebook identity', () => {
  const write = (path: string, tundra?: object, cells: object[] = []): void =>
    writeFileSync(path, JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: tundra ? { tundra } : {}, cells }))
  const open = async (p: PersistenceService, path: string): Promise<NotebookStore> => {
    const s = new NotebookStore({ persistence: p, autosaveDelayMs: 0 })
    await s.openFile(path)
    return s
  }
  const id = (s: NotebookStore): string => s.getDocument().id

  it('is stable across reopening, before and after the first save', async () => {
    const p = db()
    const f = join(dir(), 'a.ipynb')
    write(f)
    const s = await open(p, f)
    expect(s.getDocument().dirty).toBe(false)
    expect(id(await open(p, f))).toBe(id(s))
    await s.saveFile()
    expect(JSON.parse(readFileSync(f, 'utf8')).metadata.tundra.notebookId).toBe(id(s))
    expect(id(await open(p, f))).toBe(id(s))
  })

  it('a copy gets its own stable ID; a moved file keeps its ID', async () => {
    const p = db()
    const d = dir()
    const [a, b, c] = ['a', 'b', 'c'].map((x) => join(d, `${x}.ipynb`))
    write(a, { notebookId: 'orig-1' })
    const sa = await open(p, a)
    expect(id(sa)).toBe('orig-1')
    copyFileSync(a, b)
    const sb = await open(p, b)
    expect(id(sb)).not.toBe('orig-1')
    expect(id(await open(p, b))).toBe(id(sb))
    renameSync(a, c)
    expect(id(await open(p, c))).toBe('orig-1')
  })

  it('Save As to a new path gets a new ID and leaves the original alone', async () => {
    const p = db()
    const d = dir()
    const a = join(d, 'a.ipynb')
    write(a, { notebookId: 'orig-2' })
    const s = await open(p, a)
    await s.saveFile(join(d, 'b.ipynb'))
    expect(id(s)).not.toBe('orig-2')
    expect(JSON.parse(readFileSync(join(d, 'b.ipynb'), 'utf8')).metadata.tundra.notebookId).toBe(id(s))
    expect(id(await open(p, a))).toBe('orig-2')
  })

  it('first save of an untitled notebook keeps its ID', async () => {
    const s = new NotebookStore({ persistence: db(), autosaveDelayMs: 0 })
    const before = id(s)
    await s.saveFile(join(dir(), 'n.ipynb'))
    expect(id(s)).toBe(before)
  })

  it('replaces hostile IDs and repairs duplicate cell IDs', async () => {
    const f = join(dir(), 'a.ipynb')
    const cell = { id: 'same', cell_type: 'code', source: '', metadata: {}, outputs: [] }
    write(f, { notebookId: '../../etc' }, [cell, cell])
    const s = await open(db(), f)
    expect(id(s)).toMatch(/^[\w-]+$/)
    const ids = s.getDocument().cells.map((c) => c.id)
    expect(ids[0]).toBe('same')
    expect(new Set(ids).size).toBe(2)
  })

  it('keeps edits made while a save is being written', async () => {
    const s = new NotebookStore({ persistence: db(), autosaveDelayMs: 0 })
    const saving = s.saveFile(join(dir(), 'n.ipynb'))
    s.updateCellSource(s.getDocument().cells[1].id, 'late edit')
    await saving
    expect(s.getDocument().dirty).toBe(true)
    expect(s.getDocument().cells[1].source).toBe('late edit')
  })
})
