import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { OutsideWatch } from '../src/main/services/outside-watch'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
let dir = ''
let watch: OutsideWatch | null = null
afterEach(() => {
  watch?.dispose()
  rmSync(dir, { recursive: true, force: true })
})

describe('a notebook changed outside Tundra', () => {
  it('is told once per change of state, and only for its own files', async () => {
    dir = mkdtempSync(join(tmpdir(), 'tundra-watch-'))
    const told: string[] = []
    let state: string | null = null
    let checks = 0
    watch = new OutsideWatch({
      quiet: 40,
      check: async () => {
        checks++
        return state ? { file: 'n.nb.py', kind: state } : null
      },
      tell: (id, said) => told.push(`${id} ${said.file} ${said.kind}`)
    })
    watch.follow([{ sessionId: 's1', filePath: join(dir, 'n.ipynb') }])
    writeFileSync(join(dir, 'other.txt'), 'x')
    await wait(150)
    expect(checks).toBe(0)
    state = 'theirs'
    writeFileSync(join(dir, 'n.nb.py'), 'a')
    writeFileSync(join(dir, 'n.nb.py'), 'b')
    await wait(150)
    expect(told).toEqual(['s1 n.nb.py theirs'])
    // The same state again is not news; a settled one, then a new change, is
    writeFileSync(join(dir, 'n.nb.py'), 'c')
    await wait(150)
    expect(told).toHaveLength(1)
    state = null
    writeFileSync(join(dir, 'n.nb.py'), 'd')
    await wait(150)
    state = 'both'
    writeFileSync(join(dir, 'n.nb.py'), 'e')
    await wait(150)
    expect(told).toEqual(['s1 n.nb.py theirs', 's1 n.nb.py both'])
    // Closed notebooks are not watched
    watch.follow([])
    state = 'conflict'
    writeFileSync(join(dir, 'n.nb.py'), 'f')
    await wait(150)
    expect(told).toHaveLength(2)
  })
})
