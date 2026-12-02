import antigravity from '@renderer/assets/agents/antigravity.svg'
import claude from '@renderer/assets/agents/claudecode.svg'
import codex from '@renderer/assets/agents/codex.svg'
import grok from '@renderer/assets/agents/grok.svg'
import muse from '@renderer/assets/agents/muse.svg'
import opencode from '@renderer/assets/agents/opencode.svg'

/** Product marks from LobeHub Icons (MIT), see assets/agents/NOTICE.md. */
const MARKS: Record<string, string> = { antigravity, claude, codex, grok, muse, opencode }

export function AgentMark({ id }: { id: string }) {
  const src = MARKS[id]
  return src ? <span className="agent-mark" aria-hidden="true" style={{ mask: `url("${src}") center / contain no-repeat` }} /> : null
}
