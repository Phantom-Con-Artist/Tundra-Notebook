// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { AgentSendSchema } from '../src/shared/schemas/ipc'
import { buildLaunch } from '../src/main/services/agent-adapters'
import { listModels, parseModels } from '../src/main/services/agent-models'
import { chosenModel, chooseModel, modelLabel, readChoices } from '@renderer/lib/agent-models'

const AGENTS = ['antigravity', 'claude', 'codex', 'muse', 'opencode', 'grok'] as const
const req = (agentId: (typeof AGENTS)[number], model: string | null) => ({ agentId, model, prompt: 'hi', mode: 'edit' as const, mcpConfigPath: '/c.json', proxyPath: '/p.mjs', mcpUrl: 'http://127.0.0.1:1/mcp' })

describe('the model of a run', () => {
  it.each(AGENTS)('%s is told the model, before the prompt', (id) => {
    const { args } = buildLaunch(req(id, 'maker/some-model.1:free'))
    const at = args.indexOf('--model=maker/some-model.1:free')
    expect(at).toBeGreaterThan(-1)
    if (args.includes('--')) expect(at).toBeLessThan(args.indexOf('--'))
  })
  it.each(AGENTS)('%s keeps its own default when none is chosen', (id) => {
    expect(buildLaunch(req(id, null)).args.join(' ')).not.toContain('--model')
  })
  it('a name that could be an option or a command never gets in', () => {
    const send = { runId: 'r', agentId: 'codex', mode: 'edit', prompt: '', opening: true, history: [], cellId: null }
    expect(AgentSendSchema.safeParse({ ...send, model: null }).success).toBe(true)
    expect(AgentSendSchema.safeParse({ ...send, model: 'opencode/x-1.2:free' }).success).toBe(true)
    for (const model of ['--yolo', 'a b', 'a;b', '', 'a\nb', 'x'.repeat(200)]) expect(AgentSendSchema.safeParse({ ...send, model }).success).toBe(false)
  })
})

describe('the models an agent offers', () => {
  it('reads what each CLI prints', () => {
    expect(parseModels('antigravity', 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\n')).toEqual([{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }])
    expect(parseModels('opencode', 'opencode/big-pickle\nmaker/model:free\n')).toEqual([{ id: 'opencode/big-pickle', name: 'opencode/big-pickle' }, { id: 'maker/model:free', name: 'maker/model:free' }])
    expect(parseModels('grok', 'You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n').map((m) => m.id)).toEqual(['grok-4.6', 'grok-4.5'])
    expect(parseModels('muse', 'muse-wonder-1.0\nmuse-spark-1.3\n').map((m) => m.id)).toEqual(['muse-wonder-1.0', 'muse-spark-1.3'])
    expect(parseModels('codex', JSON.stringify({ models: [{ slug: 'a', display_name: 'A', visibility: 'list' }, { slug: 'b', display_name: 'B', visibility: 'hide' }] }))).toEqual([{ id: 'a', name: 'A' }])
  })
  it('leaves out what is no model, and repeats', () => {
    expect(parseModels('muse', 'error: something went wrong\n\nmuse-1\nmuse-1\n--flag\n').map((m) => m.id)).toEqual(['muse-1'])
    expect(parseModels('codex', 'not json')).toEqual([])
  })
  it('a CLI that fails says so, and does not look like one with no models', async () => {
    await expect(listModels('muse', '/nowhere/muse')).rejects.toThrow()
  })
  it('Claude Code has names for its newest models, and is not started to ask', async () => {
    expect((await listModels('claude', '/nowhere/claude')).map((m) => m.id)).toContain('opus')
  })
})

describe('the choice', () => {
  beforeEach(() => localStorage.clear())
  it('is kept for each agent', () => {
    chooseModel('codex', 'gpt-x')
    expect(chosenModel('codex')).toBe('gpt-x')
    expect(readChoices()).toEqual({ codex: 'gpt-x' })
    expect(chosenModel('grok')).toBeNull()
    chooseModel('codex', null)
    expect(chosenModel('codex')).toBeNull()
  })
  it('survives a spoiled store', () => {
    localStorage.setItem('tundra-agent-models', '{"codex": 5, "grok": "--yolo"}')
    expect(readChoices()).toEqual({})
  })
  it('is named as its CLI names it', () => {
    expect(modelLabel(null, [])).toBe('Default model')
    expect(modelLabel('a', [{ id: 'a', name: 'Model A' }])).toBe('Model A')
    expect(modelLabel('maker/b', undefined)).toBe('maker/b')
  })
})
