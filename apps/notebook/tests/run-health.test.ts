import { describe, expect, it } from 'vitest'
import { diedOfMemory, growth, runHealth } from '@renderer/lib/run-health'
import type { Sample } from '@renderer/stores/runtime-store'

const s = (at: number, ramMb: number, free = 12_000, over = {}): Sample => ({ at, kernelPid: 1, cpuPercent: 0, ramMb, ramTotalMb: 16_000, ramFreeMb: free, ...over })
const at = 100_000
const health = (over = {}) => runHealth({ now: at, startedAt: at - 5000, samples: [s(at, 300)], ...over })

describe('how a running cell is doing', () => {
  it('says nothing when there is nothing to say', () => {
    expect(health().level).toBe('ok')
    expect(health({ samples: [] }).level).toBe('ok')
    expect(health({ startedAt: at - 20_000, lastMs: 1000 }).level).toBe('ok')
  })
  it('a long run is judged against its own past', () => {
    expect(health({ startedAt: at - 40_000, lastMs: 2000 })).toMatchObject({ level: 'warn', word: 'LONG RUN', text: expect.stringContaining('Last time') })
    expect(health({ startedAt: at - 40_000, lastMs: 35_000 }).level).toBe('ok')
    expect(health({ startedAt: at - 60_000 }).level).toBe('ok')
    expect(health({ startedAt: at - 660_000, samples: [] }).word).toBe('LONG RUN')
    expect(health({ startedAt: at - 660_000, lastMs: 3_600_000, samples: [] }).level).toBe('ok')
  })
  it('memory warns, then becomes critical', () => {
    expect(health({ samples: [s(at, 8200, 5000)] }).level).toBe('warn')
    expect(health({ samples: [s(at, 12_100, 2000)] }).level).toBe('critical')
    expect(health({ samples: [s(at, 5000, 900)] }).level).toBe('critical')
  })
  it('does not blame a small notebook on a full machine', () => expect(health({ samples: [s(at, 200, 300)] }).level).toBe('ok'))
  it('sees it coming', () => {
    const climb = [0, 1, 2, 3, 4, 5].map((n) => s(at - 5000 + n * 1000, 4000 + n * 400, 8000 - n * 400))
    expect(growth(climb)).toBe(400)
    expect(health({ samples: climb })).toMatchObject({ level: 'critical', text: expect.stringMatching(/about 15 s/) })
  })
  it('one jump is not a trend', () => expect(growth([s(at - 4000, 100), s(at - 3000, 100), s(at - 2000, 100), s(at, 5000)])).toBe(0))
  it('memory outranks time, and waiting is not a fault', () => {
    expect(health({ startedAt: at - 400_000, lastMs: 1000, samples: [s(at, 13_000, 500)] }).word).toBe('MEMORY')
    expect(health({ startedAt: at - 400_000, lastMs: 1000, waitingForInput: true }).word).toBe('INPUT')
  })
  it('ignores old or odd readings', () => {
    expect(health({ samples: [s(at - 60_000, 15_000, 10)] }).level).toBe('ok')
    expect(health({ samples: [s(at, NaN, NaN)] }).level).toBe('ok')
    expect(health({ samples: [s(at, 15_000, 10, { ramTotalMb: undefined })] }).level).toBe('ok')
    expect(health({ now: at - 50_000 }).level).toBe('ok')
  })
  it('a full GPU counts', () => expect(health({ samples: [s(at, 300, 12_000, { vramUsedMb: 7900, vramTotalMb: 8000 })] })).toMatchObject({ level: 'critical', word: 'GPU FULL' }))
  it('explains a kernel that died of it', () => {
    expect(diedOfMemory([s(at, 13_000, 200)])).toContain('run out of memory')
    expect(diedOfMemory([s(at, 100, 9000)])).toBe('')
    expect(diedOfMemory([])).toBe('')
  })
})
