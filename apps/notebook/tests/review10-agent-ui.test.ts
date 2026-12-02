// @vitest-environment jsdom
// Review 10: Undo on an agent's change, and the halo across tabs
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentActivity, AgentChange } from '@shared/agent'
import { connectAgents, undoChange, useAgentStore } from '@renderer/stores/agent-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'

let change: (c: AgentChange) => void
let activity: (a: AgentActivity) => void
let off: () => void
const updateCell = vi.fn(async () => ({ revision: 1 }))
const deleteCell = vi.fn(async () => {})
const notify = vi.fn()
const cell = (id: string, source: string) => ({ id, cell_type: 'code', source, outputs: [], metadata: {} })
const doc = (source: string) => {
  const cells = [cell('a', source)]
  useNotebookStore.setState({ doc: { id: 'n', cells } as never, cellsById: new Map(cells.map((c) => [c.id, c])) as never, notify } as never)
}

beforeEach(() => {
  ;(window as unknown as { tundra: unknown }).tundra = {
    onAgentEvent: () => () => {},
    onAgentActivity: (cb: typeof activity) => ((activity = cb), () => {}),
    onAgentChange: (cb: typeof change) => ((change = cb), () => {}),
    updateCell,
    deleteCell,
    checkpointCell: vi.fn(async () => {})
  }
  useAgentStore.setState({ baselines: new Map(), touching: {}, running: null })
  updateCell.mockClear()
  notify.mockClear()
  off = connectAgents()
})
afterEach(() => off())

describe('Undo on an agent change', () => {
  it('puts back the text from before while the cell is still as the agent left it', async () => {
    doc('x = 2')
    change({ sessionId: 's', notebookId: 'n', tool: 'tundra_edit_cell', changes: [{ cellId: 'a', kind: 'changed', cellType: 'code', number: 1, before: 'x = 1', after: 'x = 2' }] })
    await undoChange('a')
    expect(updateCell).toHaveBeenCalledWith('a', 'x = 1')
  })
  it("refuses once the person has typed into it, so their work is not thrown away", async () => {
    doc('x = 2')
    change({ sessionId: 's', notebookId: 'n', tool: 'tundra_edit_cell', changes: [{ cellId: 'a', kind: 'changed', cellType: 'code', number: 1, before: 'x = 1', after: 'x = 2' }] })
    doc('x = 2\n# twenty lines of my own')
    await undoChange('a')
    expect(updateCell).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('changed after the agent edited it'))
  })
  it('a change of type alone leaves no review bar behind', () => {
    doc('x = 1')
    change({ sessionId: 's', notebookId: 'n', tool: 'tundra_set_cell_type', changes: [{ cellId: 'a', kind: 'changed', cellType: 'markdown', number: 1, before: 'x = 1', after: 'x = 1' }] })
    expect(useAgentStore.getState().baselines.size).toBe(0)
  })
})

describe('the halo', () => {
  it('belongs to the notebook it was started in', () => {
    activity({ id: 1, sessionId: 'A', cellId: 'a', kind: 'running', phase: 'start' })
    expect(useAgentStore.getState().touching.a?.sessionId).toBe('A')
  })
})
