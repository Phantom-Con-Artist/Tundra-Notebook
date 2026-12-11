import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetSessions, sessionsOf } from '../src/main/services/agent-sessions'

describe('forgetting an agent session', () => {
  afterEach(() => {
    delete process.env.CLAUDE_CONFIG_DIR
    delete process.env.CODEX_HOME
  })

  it('reads the sessions of a chat, once each, and refuses unsafe ids', () => {
    const thread = JSON.stringify([
      { agentId: 'claude', sessionId: 'aaa-1' },
      { agentId: 'claude', sessionId: 'aaa-1' },
      { agentId: 'codex', sessionId: '../../etc' },
      { agentId: 'codex', sessionId: '--help' },
      { agentId: 'grok' }
    ])
    expect(sessionsOf(thread)).toEqual([{ agentId: 'claude', id: 'aaa-1' }])
    expect(sessionsOf('not json')).toEqual([])
    expect(sessionsOf(null)).toEqual([])
  })

  it('deletes only that chat\'s files for Claude and Codex', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tundra-sess-'))
    process.env.CLAUDE_CONFIG_DIR = join(home, 'c')
    process.env.CODEX_HOME = join(home, 'x')
    mkdirSync(join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p'), { recursive: true })
    mkdirSync(join(process.env.CODEX_HOME, 'sessions', '2026', '12', '11'), { recursive: true })
    const mine = join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p', 'aaa-1.jsonl')
    const other = join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p', 'bbb-2.jsonl')
    const rollout = join(process.env.CODEX_HOME, 'sessions', '2026', '12', '11', 'rollout-2026-12-11T10-00-00-ccc-3.jsonl')
    for (const f of [mine, other, rollout]) writeFileSync(f, '{}')
    await forgetSessions([{ agentId: 'claude', id: 'aaa-1' }, { agentId: 'codex', id: 'ccc-3' }], () => null)
    expect(existsSync(mine)).toBe(false)
    expect(existsSync(rollout)).toBe(false)
    expect(existsSync(other)).toBe(true)
  })
})
