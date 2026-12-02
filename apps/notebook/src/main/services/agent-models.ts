import { execFile } from 'child_process'
import { homedir } from 'os'
import { MODEL_ID, type AgentId, type AgentModel } from '@shared/agent'
import { launchable } from './win-launch'

/** Claude Code prints no list. These names always mean its newest model of each kind. */
const CLAUDE: AgentModel[] = [
  { id: 'fable', name: 'Fable' },
  { id: 'opus', name: 'Opus' },
  { id: 'sonnet', name: 'Sonnet' },
  { id: 'haiku', name: 'Haiku' }
]

const ASK: Record<Exclude<AgentId, 'claude'>, string[]> = {
  antigravity: ['models'],
  codex: ['debug', 'models'],
  grok: ['models'],
  muse: ['exec', '--list-models'],
  opencode: ['models']
}

function codexModels(out: string): AgentModel[] {
  try {
    const { models } = JSON.parse(out) as { models?: Array<{ slug?: unknown; display_name?: unknown; visibility?: unknown }> }
    return (models ?? [])
      .filter((m) => m.visibility === 'list')
      .map((m) => ({ id: String(m.slug), name: typeof m.display_name === 'string' ? m.display_name : String(m.slug) }))
  } catch {
    return []
  }
}

/** One model to a line, in each CLI's own way; other lines are talk. */
function line(id: AgentId, text: string): AgentModel | null {
  if (id === 'antigravity') {
    const [model, name] = text.split('\t')
    return name ? { id: model.trim(), name: name.trim() } : null
  }
  const model = id === 'grok' ? /^\s*[*-]\s+(\S+)/.exec(text)?.[1] : text.trim()
  if (!model || (id === 'opencode' && !model.includes('/'))) return null
  return { id: model, name: model }
}

export function parseModels(id: AgentId, out: string): AgentModel[] {
  const found = id === 'codex' ? codexModels(out) : out.split(/\r?\n/).map((l) => line(id, l))
  const seen = new Set<string>()
  return found.filter((m): m is AgentModel => m !== null && MODEL_ID.test(m.id) && !seen.has(m.id) && Boolean(seen.add(m.id)))
}

/** What this agent's own CLI offers the person now. */
export async function listModels(id: AgentId, binary: string): Promise<AgentModel[]> {
  if (id === 'claude') return CLAUDE
  const out = await new Promise<string>((done, fail) => {
    const l = launchable(binary, ASK[id])
    const child = execFile(l.file, l.args, { cwd: homedir(), timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: l.verbatim }, (err, stdout) => (err ? fail(err) : done(stdout)))
    // Some wait for more to read
    child.stdin?.end()
  }).catch(() => '')
  const models = parseModels(id, out)
  if (!models.length) throw new Error('Its list of models could not be read.')
  return models
}
