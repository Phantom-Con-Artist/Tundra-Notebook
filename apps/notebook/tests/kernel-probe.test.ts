import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { PythonBridgeClient } from '../src/main/services/python-bridge-client'
import { EventDispatcher } from '../src/main/services/event-dispatcher'
import { say as sayMemory } from '@shared/memory'

/** An interpreter with numpy, pandas, polars, torch, jax and ipykernel: TUNDRA_ML_PYTHON. */
const ml = process.env.TUNDRA_ML_PYTHON ?? ''
const bridgePython = join(homedir(), '.tundra-notebook/bridge-env/bin/python')
type Detail = { name: string; type: string; facts: Array<[string, string]>; columns?: Array<Record<string, unknown>>; warnings: string[]; notes: string[] }
const fact = (d: Detail, k: string): string | undefined => d.facts.find(([x]) => x === k)?.[1]

describe.skipIf(!existsSync(ml))('what a kernel says about a value', () => {
  let o: Record<string, never> & Record<'numpy' | 'bad' | 'pandas' | 'polars' | 'torch' | 'jax', Record<string, Detail>> & { secs: number; rng_same: boolean; grad_same: boolean; memory: Record<string, unknown>; freed: Record<string, unknown>; bare: Record<string, unknown> }
  beforeAll(() => {
    const r = spawnSync(ml, ['-W', 'ignore', 'tests/fixtures/probe_check.py', 'resources/python'], { encoding: 'utf8', timeout: 120_000 })
    expect(r.status, r.stderr).toBe(0)
    o = JSON.parse(r.stdout.trim().split('\n').at(-1)!)
  }, 130_000)
  it('arrays: size, range, and what is not a number', () => {
    const a = o.numpy.a
    expect([fact(a, 'Shape'), fact(a, 'Type'), fact(a, 'Memory'), fact(a, 'Device')]).toEqual(['2 × 2', 'float32', '16 B', 'cpu'])
    expect(a.warnings).toEqual(['1 NaN', '1 infinite'])
    expect([fact(a, 'Min'), fact(a, 'Max'), fact(a, 'Mean')]).toEqual(['1', '2', '1.5'])
    expect(fact(o.numpy.ints, 'Mean')).toBe('4.5')
    expect(fact(o.numpy.flags, 'True')).toBe('3 of 4')
    expect(o.numpy.empty.facts.map(([k]) => k)).not.toContain('Min')
    expect(fact(o.numpy.strided, 'Max')).toBe('98')
    for (const n of ['objs', 'cplx', 'scalar', 'plain', 'text']) expect(o.numpy[n].name).toBe(n)
    expect(o.numpy.gone).toBeUndefined()
  })
  it('a huge one is looked at in part, says so, and stays quick', () => {
    expect(o.numpy.big.notes.join()).toMatch(/sample of/i)
    expect(o.secs).toBeLessThan(5)
  })
  it('a sample is not fooled by a pattern', () => {
    const share = (d: Detail): number => Number(/^(\d+) NaN/.exec(d.warnings.join())?.[1]) / Number(/sample of (\d+)/.exec(d.notes.join())?.[1])
    for (const d of [o.numpy.step, o.torch.tstep]) expect(share(d)).toBeCloseTo(1 / 32, 2)
    expect(Number(fact(o.numpy.grid, 'Mean'))).toBeCloseTo(1 / 6, 1)
    // Missing values are counted, not guessed
    expect(o.pandas.every4.columns![0]).toMatchObject({ missing: 750_000, missingPercent: 25, min: '0', max: '1' })
    expect(o.polars.pl4.columns![0]).toMatchObject({ missing: 600_000, missingPercent: 25, min: '0', max: '1' })
    expect((o as never as { np_rng_same: boolean }).np_rng_same).toBe(true)
  })
  it('odd shapes and large numbers are measured right', () => {
    expect(Number(/sample of (\d+)/.exec(o.numpy.skew.notes.join())![1])).toBeLessThanOrEqual(2_000_000)
    expect([fact(o.numpy.rgb, 'Min'), fact(o.numpy.rgb, 'Max')]).toEqual(['0', '200'])
    expect(Number(fact(o.numpy.rgb, 'Mean'))).toBeCloseTo(100, -0.5)
    expect([fact(o.numpy.flat, 'Mean'), o.numpy.flat.notes]).toEqual(['1', []])
    expect(fact(o.numpy.times, 'Spread')).toBe('0.8165')
    expect([fact(o.numpy.vast, 'Max'), fact(o.numpy.vast, 'Spread')]).toEqual(['1e+200', undefined])
    expect(o.polars.plnan.columns![0]).toMatchObject({ missing: 2, min: '1', max: '3' })
    expect(JSON.stringify(o.pandas.rare.columns)).not.toMatch(/nan|None/i)
    expect(o.pandas.rare.columns![0]).toMatchObject({ missing: 2_999_999 })
  })
  it('masked values are left out, and a matrix is measured', () => {
    const { masked, hidden, maskflag, matrix } = o.numpy
    expect([fact(masked, 'Mean'), fact(masked, 'Spread'), masked.notes.join()]).toEqual(['10', '0', '2 masked values are left out.'])
    expect(fact(hidden, 'Min')).toBeUndefined()
    expect(fact(maskflag, 'True')).toBe('1 of 2')
    expect(matrix.warnings).toEqual(['2 NaN'])
  })
  it('sparse and complex ones say what they hold', () => {
    const { vastsparse, csr, emb, embw, cgrad } = o.torch
    expect(fact(vastsparse, 'Memory')).toBe('20 B')
    expect(fact(csr, 'Memory')).toMatch(/^\d+ B$/)
    expect(fact(emb, 'Gradient size')).toBe('2.828')
    expect(fact(embw, 'Gradients')).toBe('on, size 2.828')
    expect([fact(o.torch.part, 'Gradient size'), o.torch.part.notes]).toEqual([undefined, ['Not every weight was looked at.']])
    expect(fact(cgrad, 'Gradients')).toBe('on, size 10')
  })
  it('missing values of a sampled table are of the whole table', () => {
    const c = o.pandas.huge.columns![0]
    expect(Number(c.missing) / 2_100_000).toBeCloseTo(1, 1)
    expect(o.pandas.huge.notes.join()).toContain('missing values are from a sample')
  })
  it('a value that misbehaves hides nothing else', () => {
    expect(Object.keys(o.bad).sort()).toEqual(['a', 'bad', 'slow'])
    expect(o.bad.bad.facts.length + o.bad.bad.notes.length).toBeGreaterThan(0)
  })
  it('tables: each column, what is missing, and its range', () => {
    const { df } = o.pandas
    expect(fact(df, 'Rows')).toBe('4')
    const col = (n: string) => df.columns!.find((c) => c.name === n)!
    expect(col('n')).toMatchObject({ type: 'float64', missing: 1, missingPercent: 25, min: '1', median: '3', max: '4' })
    expect(col('s')).toMatchObject({ missing: 2, missingPercent: 50 })
    expect(col('o')).toMatchObject({ missing: 1 })
    expect(col('b').min).toBeUndefined()
    expect(o.pandas.wide.columns).toHaveLength(100)
    expect(o.pandas.wide.notes.join()).toContain('100 of 500 columns')
    expect(o.pandas.dup.columns).toHaveLength(2)
    expect(o.pandas.ser.columns).toHaveLength(1)
    expect(o.pandas.multi.columns!.map((c) => c.name)).toEqual([expect.stringContaining("'a'"), expect.stringContaining("'b'")])
    expect(fact(o.pandas.nodf, 'Rows')).toBe('0')
    expect(o.polars.pf.columns!.find((c) => c.name === 'n')).toMatchObject({ missing: 1, min: '1', max: '3' })
    expect(o.polars.lazy.columns!.map((c) => c.name)).toEqual(['n', 's', 'f'])
    expect(o.polars.lazy.notes.join()).toMatch(/not computed/i)
  })
  it('tensors and models: device, gradients, and bad weights', () => {
    const { t, half, meta, sparse, ti, net } = o.torch
    expect([fact(t, 'Device'), fact(t, 'Gradients'), fact(t, 'Type')]).toEqual(['cpu', 'on, none yet', 'float32'])
    expect(t.warnings).toEqual(['1 NaN'])
    expect([fact(half, 'Type'), fact(half, 'Mean'), fact(half, 'Memory')]).toEqual(['bfloat16', '1', '32 B'])
    expect(fact(meta, 'Device')).toBe('meta')
    expect(sparse.name).toBe('sparse')
    expect(fact(ti, 'Max')).toBe('4')
    expect([fact(net, 'Parameters'), fact(net, 'Trainable'), fact(net, 'Mode'), fact(net, 'Device')]).toEqual(['29', '17', 'evaluating', 'cpu'])
    expect(net.warnings.join()).toContain('2.weight has 1 NaN')
    expect(fact(net, 'Gradient size')).toBeTruthy()
    expect(fact(o.torch.fresh_net, 'Gradient size')).toBe('none yet')
    // Looking changes nothing
    expect([o.rng_same, o.grad_same]).toEqual([true, true])
    expect(o.jax.j.warnings).toEqual(['1 NaN'])
  })
  it('memory is read and freed, and no library is imported for it', () => {
    expect(o.memory.ram).toBeGreaterThan(1e6)
    expect(o.memory.devices).toEqual([])
    expect(o.freed).toMatchObject({ before: { devices: [] }, after: { devices: [] } })
    expect(o.bare.ram).toBeGreaterThan(1e6)
  })
})

describe.skipIf(!existsSync(ml) || !existsSync(bridgePython))('through a real kernel', () => {
  const dispatcher = new EventDispatcher()
  const bridge = new PythonBridgeClient({ getBridgePythonPath: () => bridgePython, scriptPath: 'resources/python/bridge.py', dispatcher })
  const done: Array<Record<string, unknown>> = []
  const until = async (n: number): Promise<void> => { for (let i = 0; i < 300 && done.length < n; i++) await new Promise((r) => setTimeout(r, 50)) }
  const run = async (code: string): Promise<Record<string, unknown>> => {
    const n = done.length + 1
    await bridge.request('execute', { cellId: 'c', executionId: `e${n}`, code }, 's')
    await until(n)
    return done[n - 1]
  }
  beforeAll(async () => {
    dispatcher.on('event', (e: Record<string, unknown>) => e.type === 'execution_completed' && done.push(e))
    await bridge.ensureStarted()
    await bridge.request('start_kernel', { pythonPath: ml, env: {}, cwd: '/tmp' }, 's', 60_000)
  }, 70_000)
  afterAll(async () => bridge.shutdown())
  it('tells what a run added, and nothing when it failed', async () => {
    const first = await run('import numpy as np')
    expect(first.status).toBe('ok')
    const big = await run('x = np.ones(40_000_000)')
    expect((big.memory as { ram: number }).ram).toBeGreaterThan(280e6)
    const less = await run('del x')
    expect((less.memory as { ram: number }).ram).toBeLessThan(-280e6)
    expect((await run('1/0')).memory).toBeUndefined()
    // Once torch is there the kernel is asked, and the first answer is not mistaken for growth
    await run('import torch')
    const t = (await run('tensor = torch.ones(40_000_000)')).memory as { ram: number }
    expect(t.ram).toBeGreaterThan(120e6)
    expect(t.ram).toBeLessThan(400e6)
    // It left nothing in the notebook's names or history
    await run('seen = sorted(n for n in globals() if not n.startswith("_"))')
    const vars = await bridge.request<{ variables: Array<{ name: string; preview: string }> }>('inspect_variables', {}, 's')
    expect(vars.variables.find((v) => v.name === 'seen')!.preview).not.toMatch(/tundra|\bout\b|\bd\b'/)
  }, 60_000)
  it('a failed run and a late import are blamed on nobody', async () => {
    await run('held = np.ones(30_000_000)\nraise ValueError')
    expect(Math.abs(((await run('y = 1')).memory as { ram: number }).ram)).toBeLessThan(60e6)
  }, 60_000)
  it('a run is timed from when it starts, and a question in between is not its time', async () => {
    const slow = bridge.request('variable_details', { names: ['x', 'm', 'y'] }, 's')
    const r = await run('z = 1')
    await slow
    expect(r.durationMs).toBeLessThan(400)
  }, 60_000)
  it('a restart answers those who wait', async () => {
    const t = Date.now()
    const asked = bridge.request('variable_details', { names: ['y'] }, 's').catch((e: Error) => e.message)
    await bridge.request('restart_kernel', {}, 's', 60_000)
    await asked
    expect(Date.now() - t).toBeLessThan(15_000)
    expect((await run('1')).status).toBe('ok')
    await run('import numpy as np')
  }, 60_000)
  it('answers about values, and not while a cell runs', async () => {
    await run('import numpy as np\nm = np.array([1.0, np.nan])')
    const r = await bridge.request<{ details: Detail[] }>('variable_details', { names: ['m', 'nope'] }, 's')
    expect(r.details.map((d) => [d.name, d.warnings])).toEqual([['m', ['1 NaN']]])
    expect(await bridge.request('kernel_memory', {}, 's')).toMatchObject({ devices: [] })
    expect(await bridge.request('free_memory', {}, 's', 30_000)).toMatchObject({ before: {}, after: {} })
    const n = done.length
    await bridge.request('execute', { cellId: 'c', executionId: 'slow', code: 'import time; time.sleep(1.5)' }, 's')
    await expect(bridge.request('variable_details', { names: ['m'] }, 's')).rejects.toThrow('running')
    await until(n + 1)
  }, 60_000)
})

describe('memory in words', () => {
  const MB = 1024 * 1024
  it('says only what is worth saying', () => {
    expect(sayMemory({ ram: 3 * MB })).toBe('')
    expect(sayMemory({ ram: 400 * MB })).toBe('+400 MB RAM')
    expect(sayMemory({ ram: -400 * MB, vram: 3174 * MB })).toBe('+3.1 GB VRAM, −400 MB RAM')
    expect(sayMemory({ ram: 0, vram: 5 * MB })).toBe('')
    expect(sayMemory(undefined)).toBe('')
  })
})
