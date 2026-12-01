// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent, TurnBlock } from '@shared/agent'
import { BRIEFING, READ_TOOLS } from '@shared/agent-briefing'
import { buildLaunch, parseLine } from '../src/main/services/agent-adapters'
import { composePrompt, type AgentRun } from '../src/main/services/agent-chat'
import { mention } from '@renderer/lib/agents'
import { oldInputs, planFor, rippleFrom } from '@renderer/lib/sequence'
import { foldBlocks } from '@renderer/lib/timeline'
import { groupText, nameCells, rowText } from '@renderer/lib/worklog'

const AGENTS = ['antigravity', 'claude', 'codex', 'muse', 'opencode', 'grok'] as const
const req = (agentId: (typeof AGENTS)[number], over = {}) => ({ agentId, prompt: '--rm -rf /', mode: 'edit' as const, mcpConfigPath: '/c.json', proxyPath: '/p.mjs', mcpUrl: 'http://127.0.0.1:1/mcp', ...over })

describe('starting agents', () => {
  it.each(AGENTS)('%s never sees the prompt as an option', (id) => {
    const { args } = buildLaunch(req(id))
    const at = args.findIndex((a) => a.includes('--rm -rf /'))
    expect(args[at] === '--rm -rf /' ? args[at - 1] === '--' : /^(-p=|--single=)/.test(args[at])).toBe(true)
  })
  it('ask mode narrows what each agent may do', () => {
    expect(buildLaunch(req('claude', { mode: 'ask' })).args.join(' ')).not.toContain('edit_cell')
    expect(buildLaunch(req('codex', { mode: 'ask' })).args).toContain('read-only')
    expect(buildLaunch(req('opencode', { mode: 'ask' })).env.OPENCODE_CONFIG_CONTENT).toContain('deny')
    expect(buildLaunch(req('muse', { mode: 'ask' })).args).toContain('--disable-write')
  })
})

describe('the briefing', () => {
  const run = (over: Partial<AgentRun>): AgentRun => ({ runId: 'r', agentId: 'claude', mode: 'edit', prompt: '', opening: true, history: [], cellId: null, binary: '', cwd: null, proxyPath: '', mcpUrl: '', notebookName: 'n.ipynb', cell: null, ...over })
  it('says what Tundra is, the tools, and how to start', () => {
    for (const t of ['tundra_read_notebook', 'tundra_edit_cell', 'tundra_run_cell', 'tundra_install_packages']) expect(BRIEFING).toContain(t)
    expect(composePrompt(run({}))).toMatch(/This is the start\. Follow "How to start" now/)
    expect(BRIEFING).toMatch(/empty.*ask the person/s)
    expect(BRIEFING).toMatch(/wait for a request/)
  })
  it('carries the conversation, the cell and the mode', () => {
    const p = composePrompt(run({ opening: false, prompt: 'Plot it', mode: 'ask', history: [{ prompt: 'hi', answer: 'hello', agentId: 'codex' }], cellId: 'x', cell: { number: 4, source: 'a = 1' } }))
    expect(p).toContain('codex: hello')
    expect(p).toContain('cell 4 (cellId x)')
    expect(p).toContain('Ask mode')
    expect(p.trim().endsWith('Plot it')).toBe(true)
  })
  it('read tools cannot change anything', () => {
    for (const t of READ_TOOLS) expect(t).not.toMatch(/edit|insert|delete|run|install|create|save|update/)
  })
})

const fold = (lines: Array<[(typeof AGENTS)[number], object]>): TurnBlock[] =>
  lines.flatMap(([id, o]) => parseLine(id, 'r', JSON.stringify(o)).events).reduce<TurnBlock[]>((b, e: AgentEvent, i) => foldBlocks(b, e, i), [])
const said = (blocks: TurnBlock[]): string[] => blocks.flatMap((b) => (b.kind === 'text' ? [b.text.trim()] : b.items.map((i) => (i.kind === 'tool' ? `${rowText(i).lead} ${rowText(i).object} ${i.status}` : i.kind))))

describe('reading agents', () => {
  nameCells((r) => ('index' in r ? `cell ${r.index + 1}` : r.id === 'abc' ? 'cell 11' : 'a deleted cell'))
  it('claude and grok', () => {
    for (const id of ['claude', 'grok'] as const)
      expect(said(fold([
        [id, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } }],
        [id, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__tundra-notebook__tundra_run_cell', input: { cellId: 'abc' } }] } }],
        [id, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '42' }] }] } }],
        [id, { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Done.' } } }]
      ]))).toEqual(['thought', 'Ran cell 11 done', 'Done.'])
  })
  it('codex', () => {
    expect(said(fold([
      ['codex', { type: 'item.started', item: { id: '1', type: 'mcp_tool_call', server: 'tundra-notebook', tool: 'tundra_edit_cell', arguments: { index: 12, source: 'x' } } }],
      ['codex', { type: 'item.completed', item: { id: '1', type: 'mcp_tool_call', server: 'tundra-notebook', tool: 'tundra_edit_cell', arguments: { index: 12, source: 'x' }, status: 'completed' } }],
      ['codex', { type: 'item.completed', item: { type: 'agent_message', text: 'Edited.' } }]
    ]))).toEqual(['Edited cell 13 done', 'Edited.'])
  })
  it('antigravity', () => {
    expect(said(fold([
      ['antigravity', { event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', step_index: 1, tool_name: 'tundra_read_notebook', tool_info: { parameters: {} } } }],
      ['antigravity', { event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', step_index: 1, tool_name: 'tundra_read_notebook', tool_info: { output: 'x' } } }],
      ['antigravity', { event: 'step_update', step_update: { text_delta: 'Hi' } }]
    ]))).toEqual(['Read the notebook done', 'Hi'])
  })
  it('opencode and muse', () => {
    expect(said(fold([['opencode', { type: 'tool_use', part: { tool: 'tundra-notebook_tundra_read_cell', callID: 'c', state: { input: { cellId: 'abc' }, output: 'y', status: 'completed' } } }], ['opencode', { type: 'text', part: { text: 'Ok' } }]]))).toEqual(['Read cell 11 done', 'Ok'])
    expect(said(fold([['muse', { payload_type: 'run.output.delta', payload: { text: 'Hey' } }]]))).toEqual(['Hey'])
  })
  it('sums up in notebook words', () => {
    const blocks = fold([4, 5, 8].flatMap((index, n): Array<['claude', object]> => [
      ['claude', { type: 'assistant', message: { content: [{ type: 'tool_use', id: `${n}`, name: 'mcp__tundra-notebook__tundra_run_cell', input: { index } }] } }],
      ['claude', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `${n}`, content: 'ok' }] } }]
    ]))
    expect(blocks[0].kind === 'work' && groupText(blocks[0].items)).toBe('Ran cells 5, 6 and 9')
  })
  it('ignores what it does not understand', () => {
    for (const id of AGENTS) for (const line of ['', 'not json', '[]', '{"type":"assistant","message":null}', '{"item":{}}', '{"event":"step_update"}']) expect(parseLine(id, 'r', line).events).toEqual([])
  })
  it('sends a message where it is addressed', () => {
    expect(mention('@agy fix it')).toEqual({ agentId: 'antigravity', rest: 'fix it' })
    expect(mention('@nobody fix it').agentId).toBeNull()
  })
})

describe('what to run', () => {
  const link = (from: string, to: string, status: 'ran' | 'old' | 'planned' = 'ran', certain = true) => ({ from, to, names: ['x'], certain, status })
  const st = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, state]) => [k, { state }])) as never
  const order = ['a', 'b', 'c', 'd']
  it('an old input reaches everything that uses it', () => {
    const s = { links: [link('a', 'b', 'old'), link('b', 'c')], missing: {}, opaque: [] }
    expect([...oldInputs(s, order, st({ a: 'fresh', b: 'fresh', c: 'fresh', d: 'fresh' })).keys()]).toEqual(['b', 'c'])
  })
  it('a function that reads a name later is not out of date by itself', () => {
    const s = { links: [link('a', 'b', 'old', false)], missing: {}, opaque: [] }
    expect(oldInputs(s, order, st({ a: 'fresh', b: 'fresh' })).size).toBe(0)
  })
  it('plans only what is needed, in order', () => {
    const s = { links: [link('a', 'b'), link('b', 'd'), link('a', 'c')], missing: {}, opaque: [] }
    expect(planFor(s, order, st({ a: 'fresh', b: 'stale', c: 'not_run', d: 'fresh' }), 'd')).toEqual(['b', 'd'])
    expect(planFor(s, order, st({ a: 'stale', b: 'fresh', c: 'fresh', d: 'fresh' }), 'd')).toEqual(['a', 'b', 'd'])
    expect(rippleFrom(s, order, 'b')).toEqual(['b', 'd'])
  })
})
void vi
