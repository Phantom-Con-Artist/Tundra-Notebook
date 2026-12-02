import { describe, expect, it } from 'vitest'
import { join } from 'path'
import { buildSequence } from '../src/main/services/notebook-tree'
import { CodeAnalyzer } from '../src/main/services/code-analyzer'
import { packageMap } from '../src/main/services/export-service'
import { installName, rowsFor } from '@renderer/lib/packages'
import { kindOf, sortVariables, variableRows } from '@renderer/lib/variables'

const script = join(process.cwd(), 'resources/python/analyzer.py')
const p = (name: string, modules: string[], needs: string[] = []) => ({ name, version: '1', summary: '', modules, needs })

describe('packages by use', () => {
  it('splits what is imported, what that needs, and the rest', () => {
    const rows = rowsFor({ packages: [p('Pandas', ['pandas'], ['numpy', 'python-dateutil']), p('numpy', ['numpy']), p('python_dateutil', ['dateutil'], ['six']), p('six', ['six']), p('flask', ['flask'])], local: [], missing: [] }, { b: ['pandas'], a: ['pandas'] }, ['a', 'b'])
    expect(rows.map((r) => [r.name, r.use])).toEqual([['Pandas', 'used'], ['numpy', 'needed'], ['python_dateutil', 'needed'], ['six', 'needed'], ['flask', 'idle']])
    expect(rows[0].cells).toEqual(['a', 'b'])
    expect(rows[3].because).toEqual(['Pandas'])
  })
  it('survives packages that need each other', () => {
    expect(rowsFor({ packages: [p('a', ['a'], ['b']), p('b', ['b'], ['a'])], local: [], missing: [] }, { x: ['a'] }, ['x']).map((r) => r.use)).toEqual(['used', 'needed'])
  })
  it('never guesses an install name without saying so', () => {
    expect(installName('cv2')).toEqual({ name: 'opencv-python', sure: true })
    expect(installName('numpy').sure).toBe(true)
    expect(installName('somethingodd')).toEqual({ name: 'somethingodd', sure: false })
  })
  it('reads a real environment', async () => {
    const m = await packageMap('python3', script, ['os', 'json', 'no_such_module_xyz'], null)
    expect(m.missing).toEqual(['no_such_module_xyz'])
    expect(m.packages.every((x) => x.name && x.version)).toBe(true)
  })
})

describe('variables by life', () => {
  const v = (name: string, type = 'int') => ({ name, type, preview: '' })
  it('knows kinds', () => {
    expect(['DataFrame', 'ndarray', 'float64', 'bool', 'str', 'dict', 'function', 'type', 'Thing'].map((type) => kindOf({ type }))).toEqual(['data', 'data', 'number', 'number', 'text', 'collection', 'function', 'function', 'other'])
  })
  it('counts changes and uses, and finds what nothing uses or makes', async () => {
    const an = new CodeAnalyzer({ scriptPath: script, timeoutMs: 5000 })
    const cells = await Promise.all([['a', 'x = 1\nlonely = 2'], ['b', 'x += 1'], ['c', 'print(x)']].map(async ([id, s]) => ({ id, names: await an.names('python3', s), run: null })))
    const s = buildSequence(cells, [], new Map([['x', { changes: 5, last: 9 }], ['lonely', { changes: 1, last: 3 }], ['ghost', { changes: 2, last: 8 }], ['__proto__', { changes: 1, last: 1 }]]))
    const rows = variableRows([v('x'), v('lonely'), v('ghost'), v('constructor'), v('__proto__')], s.names!)
    const by = Object.fromEntries(rows.map((r) => [r.name === '__proto__' ? 'proto' : r.name, r]))
    expect(by.x).toMatchObject({ changes: 5, writers: ['a', 'b'], readers: ['b', 'c'], unused: false, leftOver: false })
    expect(by.lonely.unused).toBe(true)
    expect(by.ghost.leftOver).toBe(true)
    expect(by.constructor).toMatchObject({ changes: 0, leftOver: true })
    expect(sortVariables(rows, 'changed').map((r) => r.name)[0]).toBe('x')
    expect(sortVariables(rows, 'recent').map((r) => r.name).slice(0, 2)).toEqual(['x', 'ghost'])
    an.dispose()
  })
})

describe('reading variables', () => {
  it('shows the rest when one cannot be shown', async () => {
    const { execFileSync } = await import('child_process')
    const { readFileSync } = await import('fs')
    const src = readFileSync('resources/python/bridge.py', 'utf8')
    const part = src.slice(src.indexOf('VAR_INTROSPECT_CODE ='), src.indexOf('def log_err'))
    const out = execFileSync('python3', ['-c', `${part}
ns = {}
exec('''
class Bad:
    def __repr__(self): raise ValueError
class Worse:
    def __getattr__(self, n): raise RuntimeError
    @property
    def shape(self): raise RuntimeError
good = 1
bad = Bad()
worse = Worse()
big = list(range(10**6))
deep = []
deep.append(deep)
text = "x" * 10**6
''', ns)
print(eval(VAR_INTROSPECT_EXPR, ns))`], { encoding: 'utf8' })
    const v = Object.fromEntries((JSON.parse(out) as Array<{ name: string; preview: string }>).map((x) => [x.name, x.preview]))
    expect(Object.keys(v)).toEqual(expect.arrayContaining(['good', 'bad', 'worse', 'big', 'deep', 'text']))
    expect(v.bad).toContain('Bad')
    expect(v.big.length).toBeLessThan(161)
  })
})

describe('variables, as the kernel reported them', () => {
  it('say which cell made each one last, and which are ghosts', () => {
    const v = (name: string) => ({ name, type: 'int', preview: '1' })
    const names = { x: { writers: ['a', 'b'], readers: [], changes: 2, last: 2 }, old: { writers: [], readers: [], changes: 1, last: 1 }, guess: { writers: [], readers: [], changes: 0, last: 0 } }
    const kernel = { watching: true, held: { x: { cell: 'b', order: 2 }, old: { cell: 'gone', order: 1 } }, notes: {}, ghosts: [{ name: 'old', from: 'gone', why: 'deleted' as const }] }
    const rows = variableRows([v('x'), v('old'), v('guess')], names, kernel)
    expect(rows.map((r) => [r.name, r.madeBy, r.ghost, r.leftOver])).toEqual([['x', 'b', undefined, false], ['old', 'gone', 'deleted', true], ['guess', undefined, undefined, true]])
    // Not watched: only the code's word
    expect(variableRows([v('x')], names, { ...kernel, watching: false })[0].madeBy).toBeUndefined()
  })
})
