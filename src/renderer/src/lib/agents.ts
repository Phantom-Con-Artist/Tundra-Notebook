import type { AgentId } from '@shared/agent'

export const AGENT_NAMES: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  muse: 'Muse',
  grok: 'Grok'
}

/** Short names people type after @. */
export const HANDLES: Record<AgentId, string> = { claude: 'claude', codex: 'codex', antigravity: 'agy', opencode: 'opencode', muse: 'muse', grok: 'grok' }

export const isChatAgent = (id: string): id is AgentId => id in AGENT_NAMES

export function agentName(id: string | null): string {
  return id && isChatAgent(id) ? AGENT_NAMES[id] : 'An agent'
}

/** "@agy do this" goes to that agent. */
export function mention(text: string): { agentId: AgentId | null; rest: string } {
  const m = /^@(\w+)\s+([\s\S]+)$/.exec(text.trim())
  const hit = m && (Object.entries(HANDLES) as Array<[AgentId, string]>).find(([id, h]) => h === m[1].toLowerCase() || id === m[1].toLowerCase())
  return hit ? { agentId: hit[0], rest: m[2].trim() } : { agentId: null, rest: text.trim() }
}
