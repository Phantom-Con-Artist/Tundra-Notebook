// @vitest-environment jsdom
import React, { act } from 'react'
;(globalThis as { React?: unknown }).React = React
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

let stale = true
let running = false
vi.mock('@renderer/stores/discipline-store', () => ({ useDisciplineStore: (f: (s: unknown) => unknown) => f({ snapshot: null, tabs: {} }) }))
vi.mock('@renderer/lib/cell-state', () => ({
  codeStates: () => [{ id: 'a', state: stale ? 'stale' : 'fresh' }],
  lookOf: () => ({}),
  truthParts: (s: string[]) => [...(running ? [{ text: '1 running', tone: 'running' }] : []), ...(s.includes('stale') ? [{ text: '1 stale', tone: 'stale' }] : [])]
}))
vi.mock('@renderer/components/Sequence', () => ({ useOldInputs: () => (stale ? new Set(['b']) : new Set()) }))
vi.mock('@renderer/stores/notebook-store', () => ({ useNotebookStore: (f: (s: unknown) => unknown) => f({ doc: { cells: [] }, cellsById: new Map() }) }))
vi.mock('@renderer/stores/ui-store', () => ({ useUiStore: Object.assign((f: (s: unknown) => unknown) => f({ truthOpen: false }), { setState: () => {} }) }))
vi.mock('@renderer/lib/actions', () => ({}))

it('what was said before does not stay beside what is said now', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { Truth } = await import('@renderer/components/Truth')
  const host = document.createElement('div')
  const root = createRoot(host)
  const said = async (nowStale: boolean, nowRunning = false): Promise<string> => {
    stale = nowStale
    running = nowRunning
    await act(async () => root.render(<Truth key="t" />))
    return host.querySelector('[role=status]')!.textContent!
  }
  expect(await said(true)).toBe('1 stale, 1 with old input')
  // Something new comes first, so the others move
  expect(await said(true, true)).toBe('1 running, 1 stale, 1 with old input')
  expect(await said(true)).toBe('1 stale, 1 with old input')
  expect(await said(false)).toBe('All current')
})
