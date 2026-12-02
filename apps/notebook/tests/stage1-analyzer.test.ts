import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CodeAnalyzer, fallbackFacts } from '../src/main/services/code-analyzer'
import { diffStatements } from '../src/main/services/statement-diff'

const py = 'python3'
const an = new CodeAnalyzer({ scriptPath: join(process.cwd(), 'resources/python/analyzer.py'), timeoutMs: 5000 })
afterAll(() => an.dispose())
const hash = async (src: string): Promise<string> => (await an.analyze(py, src))!.semanticHash
const marks = async (ran: string, cur: string) => {
  const [a, b] = await Promise.all([an.analyze(py, ran), an.analyze(py, cur)])
  return diffStatements((a ?? fallbackFacts(ran)).statements, (b ?? fallbackFacts(cur)).statements)
}
const brief = async (ran: string, cur: string) =>
  (await marks(ran, cur)).map((m) => `${m.kind}@${m.line}${m.ranSource ? ` ran:${m.ranSource}` : ''}`)

describe('semantic hash', () => {
  it.each([
    ['comment', 'x=1', 'x = 1  # hi'],
    ['blank lines', 'x=1\ny=2', 'x=1\n\n\ny=2'],
    ['quotes', "x='a'", 'x="a"'],
    ['parentheses', 'x=(1+2)', 'x=1+2'],
    ['comment after ;', 'df;', 'df;  # quiet']
  ])('harmless: %s', async (_n, a, b) => expect(await hash(a)).toBe(await hash(b)))

  it.each([
    ['value', 'x=1', 'x=2'],
    ['rename', 'x=1', 'y=1'],
    ['docstring', "def f():\n '''a'''", "def f():\n '''b'''"],
    ['number type', 'x=1', 'x=1.0'],
    ['trailing ;', 'df', 'df;'],
    ['order', 'a=1\nb=2', 'b=2\na=1']
  ])('change: %s', async (_n, a, b) => expect(await hash(a)).not.toBe(await hash(b)))

  it('accepts top-level await and empty cells', async () => {
    expect(await an.analyze(py, 'await x()')).not.toBeNull()
    expect((await an.analyze(py, ''))!.statements).toEqual([])
  })

  it('returns null for half-typed code and pathological input; magics are read around', async () => {
    for (const src of ['def f(', '\0', '('.repeat(5000), '%%bash\nls']) {
      expect(await an.analyze(py, src)).toBeNull()
    }
    for (const src of ['%matplotlib inline', '!ls']) expect(await an.analyze(py, src)).not.toBeNull()
    expect(await an.analyze(py, 'x=1')).not.toBeNull()
  })
})

describe('statement marks', () => {
  it('labels changed, new and removed statements on the right lines', async () => {
    expect(await brief('a=1\nb=2\nc=3', 'a=1\nb=20\nc=3')).toEqual(['changed@2 ran:b=2'])
    expect(await brief('a=1', 'a=1\n\nb=2')).toEqual(['new@3'])
    expect(await brief('a=1\nb=2\nc=3', 'a=1\nc=3')).toEqual(['removed@1 ran:b=2'])
    expect(await brief('a=1\nb=2', 'b=2')).toEqual(['removed@0 ran:a=1'])
  })
  it('a moved statement is moved, not removed and added', async () => {
    expect((await marks('a=1\nb=2\nc=3', 'b=2\nc=3\na=1')).map((m) => m.kind)).toEqual(['moved'])
  })
  it('no marks for harmless edits', async () => {
    expect(await marks('a=1', '# note\na = 1')).toEqual([])
  })
  it('includes decorators and multi-line statements', async () => {
    expect(await brief('@d\ndef f():\n  return 1', '@d\ndef f():\n  return 2')).toEqual([
      'changed@1 ran:@d\ndef f():\n  return 1'
    ])
  })
  it('several statements on one line: marked but not revertible', async () => {
    const m = await marks('a=1; b=2', 'a=1; b=3')
    expect(m).toMatchObject([{ kind: 'changed', line: 1, ranSource: 'b=2', revertible: false }])
  })
  it('form feeds and Unicode separators do not shift lines', async () => {
    expect(await brief('s=" "\nb=1', 's=" "\nb=2')).toEqual(['changed@2 ran:b=1'])
    expect(await brief('é="ü"; a=1\nb=1', 'é="ü"; a=1\nb=2')).toEqual(['changed@2 ran:b=1'])
  })
  it('falls back to lines for magics and half-typed code', async () => {
    expect(await brief('%time x\ny=1', '%time x\ny=2')).toEqual(['changed@2 ran:y=1'])
  })
})

describe('analyzer process', () => {
  it('never executes the code it reads', async () => {
    const d = mkdtempSync(join(tmpdir(), 'tundra-an-'))
    const f = join(d, 'pwned')
    await an.analyze(py, `open(${JSON.stringify(f)}, "w")\nimport os; os._exit(1)`)
    expect(existsSync(f)).toBe(false)
    expect(await an.analyze(py, 'ok = 1')).not.toBeNull()
    rmSync(d, { recursive: true })
  })
  it('recovers after a crash and gives up cleanly on a bad interpreter or a hang', async () => {
    const d = mkdtempSync(join(tmpdir(), 'tundra-an-'))
    const hang = join(d, 'hang.py')
    writeFileSync(hang, 'import time\ntime.sleep(60)')
    const slow = new CodeAnalyzer({ scriptPath: hang, timeoutMs: 200 })
    expect(await slow.analyze(py, 'x=1')).toBeNull()
    expect(slow.available(py)).toBe(false)
    slow.dispose()
    const bad = new CodeAnalyzer({ scriptPath: hang, timeoutMs: 200 })
    expect(await bad.analyze('/no/such/python', 'x=1')).toBeNull()
    expect(bad.available('/no/such/python')).toBe(false)
    bad.dispose()
    an.killAll()
    expect(await an.analyze(py, 'after_crash = 1')).not.toBeNull()
    rmSync(d, { recursive: true })
  })
})
