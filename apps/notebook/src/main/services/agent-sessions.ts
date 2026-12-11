import { execFile } from 'child_process'
import { existsSync, readdirSync, rmSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { AgentId, AgentTurn } from '@shared/agent'

export interface AgentSession {
  agentId: AgentId
  id: string
}

// An id ends up in a path or a command line: nothing else may get through
const SAFE_ID = /^[A-Za-z0-9][\w.:-]{0,127}$/

/** The sessions the agents kept for a saved chat. */
export function sessionsOf(thread: string | null): AgentSession[] {
  let turns: AgentTurn[]
  try {
    turns = JSON.parse(thread ?? '[]') as AgentTurn[]
  } catch {
    return []
  }
  const seen = new Set<string>()
  const out: AgentSession[] = []
  for (const t of Array.isArray(turns) ? turns : []) {
    if (typeof t?.sessionId !== 'string' || !SAFE_ID.test(t.sessionId) || seen.has(t.sessionId)) continue
    seen.add(t.sessionId)
    out.push({ agentId: t.agentId, id: t.sessionId })
  }
  return out
}

const run = (file: string, args: string[]): Promise<void> =>
  new Promise((resolve) => execFile(file, args, { timeout: 15_000, windowsHide: true }, () => resolve()))

function removeFiles(root: string, match: (name: string) => boolean): void {
  if (!existsSync(root)) return
  try {
    for (const rel of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (match(rel.split(/[\\/]/).at(-1) ?? '')) rmSync(join(root, rel), { force: true, recursive: true })
    }
  } catch {
    // Left where it is
  }
}

/**
 * Deleting a chat deletes what the agents kept of it, so nothing piles up in their own history.
 * Best effort: an agent that is gone, or a session already deleted, is not an error.
 */
export async function forgetSessions(sessions: AgentSession[], binary: (id: AgentId) => string | null): Promise<void> {
  for (const { agentId, id } of sessions) {
    const bin = binary(agentId)
    switch (agentId) {
      case 'claude': {
        const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')
        if (!existsSync(root)) break
        for (const dir of readdirSync(root)) rmSync(join(root, dir, `${id}.jsonl`), { force: true })
        break
      }
      case 'codex':
        removeFiles(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'), (n) => n.startsWith('rollout-') && n.endsWith(`-${id}.jsonl`))
        break
      case 'opencode':
        if (bin) await run(bin, ['session', 'delete', id])
        break
      case 'grok':
        if (bin) await run(bin, ['sessions', 'delete', id])
        break
      case 'antigravity':
        if (bin) await run(bin, ['conversations', 'clean', '--yes', id])
        break
    }
  }
}
