/**
 * How each agent's command line is started and how its output is read.
 * Ported from Odrie's engine (crates/engine/src/adapters.rs), the owner's project.
 */
import type { AgentEvent, AgentId, AgentMode } from '@shared/agent'
import { READ_TOOLS } from '@shared/agent-briefing'

type Json = Record<string, unknown>
type Out = { events: AgentEvent[]; final: string | null }

const MAX_INPUT = 2000
const MAX_OUTPUT = 16_000

const capped = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max)}\n… [truncated]`)
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (o: Json | null | undefined, key: string): string | null => (typeof o?.[key] === 'string' ? (o[key] as string) : null)
const num = (o: Json | null | undefined, key: string): number => (typeof o?.[key] === 'number' && Number.isFinite(o[key]) ? (o[key] as number) : 0)

function inputJson(v: unknown): string | null {
  const s = JSON.stringify(v)
  return !s || s === '{}' || s === 'null' ? null : capped(s, MAX_INPUT)
}

function resultText(v: unknown): string | null {
  const text =
    typeof v === 'string'
      ? v
      : Array.isArray(v)
        ? v.map((p) => str(obj(p), 'text') ?? '').filter(Boolean).join('\n')
        : v === null || v === undefined
          ? ''
          : JSON.stringify(v)
  return text.trim() ? capped(text, MAX_OUTPUT) : null
}

const TARGETS = ['path', 'absolutepath', 'file_path', 'command', 'commandline', 'query', 'url', 'pattern', 'searchpath', 'cellid', 'index', 'description']
function targetOf(params: Json | null, skip: string[] = []): string {
  if (!params) return ''
  for (const key of TARGETS)
    for (const [k, v] of Object.entries(params)) {
      if (k.toLowerCase() === key && !skip.includes(key) && (typeof v === 'string' || typeof v === 'number')) return String(v).slice(0, 300)
    }
  return ''
}

/** `/bin/bash -lc 'cat note.txt'` to `cat note.txt`: codex wraps every command. */
function unwrapShell(cmd: string): string {
  const m = /^(?:\/bin\/)?(?:bash -lc|sh -c|zsh -lc) ([\s\S]+)$/.exec(cmd)
  if (!m) return cmd
  const r = m[1].trim()
  if (r.startsWith("'") && r.endsWith("'")) return r.slice(1, -1).replaceAll("'\\''", "'")
  if (r.startsWith('"') && r.endsWith('"')) return r.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
  return r
}

export interface Launch {
  args: string[]
  env: Record<string, string>
}

export interface LaunchRequest {
  agentId: AgentId
  prompt: string
  model?: string | null
  mode: AgentMode
  /** Files the agent reads Tundra's connection from, for CLIs that take one per run. */
  mcpConfigPath: string
  proxyPath: string
  mcpUrl: string
  /** The agent's session from the last turn: carry on in it instead of starting over. */
  resume?: string | null
}

/**
 * The prompt is untrusted text, so it always sits where no CLI can read it as
 * an option: glued to its flag, or the only argument after `--`.
 */
export function buildLaunch(r: LaunchRequest): Launch {
  const ask = r.mode === 'ask'
  const model = r.model ? [`--model=${r.model}`] : []
  const resume = r.resume || null
  const server = { command: 'node', args: [r.proxyPath, '--url', r.mcpUrl] }
  switch (r.agentId) {
    case 'claude':
      return {
        args: [
          '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...model,
          '--mcp-config', r.mcpConfigPath,
          '--permission-mode', ask ? 'default' : 'acceptEdits',
          '--allowedTools', ask ? ['Read', 'Grep', 'Glob', ...READ_TOOLS.map((t) => `mcp__tundra-notebook__${t}`)].join(',') : 'mcp__tundra-notebook',
          ...(resume ? [`--resume=${resume}`] : []),
          '--', r.prompt
        ],
        env: {}
      }
    case 'codex':
      return {
        args: [
          'exec', ...(resume ? ['resume'] : []), '--json', ...model, '--skip-git-repo-check',
          // `exec resume` has no --sandbox of its own
          ...(resume ? ['-c', `sandbox_mode="${ask ? 'read-only' : 'workspace-write'}"`] : ['--sandbox', ask ? 'read-only' : 'workspace-write']),
          '-c', `mcp_servers.tundra-notebook.command=${JSON.stringify(server.command)}`,
          '-c', `mcp_servers.tundra-notebook.args=${JSON.stringify(server.args)}`,
          '-c', 'mcp_servers.tundra-notebook.default_tools_approval_mode="approve"',
          '--', ...(resume ? [resume] : []), r.prompt
        ],
        env: {}
      }
    case 'antigravity':
      return { args: [`-p=${r.prompt}`, ...(resume ? [`--conversation=${resume}`] : []), ...model, '--output-format', 'stream-json', '--mode', ask ? 'plan' : 'accept-edits'], env: {} }
    case 'muse':
      return {
        args: ['exec', '--json', ...model, '--workspace', '.', ...(ask ? ['--disable-write', '--disable-shell'] : []), '--', r.prompt],
        env: {}
      }
    case 'opencode':
      return {
        args: ['run', '--standalone', '--format', 'json', '--thinking', ...(resume ? [`--session=${resume}`] : []), ...model, ...(ask ? ['--agent', 'plan'] : []), '--', r.prompt],
        env: ask ? { OPENCODE_CONFIG_CONTENT: JSON.stringify(denied()) } : {}
      }
    case 'grok':
      return {
        args: ['--output-format', 'streaming-messages-json', ...(resume ? [`--resume=${resume}`] : []), ...model, '--include-partial-messages', '--permission-mode', ask ? 'plan' : 'acceptEdits', `--single=${r.prompt}`],
        env: {}
      }
  }
}

function denied(): Json {
  const deny = { edit: 'deny', bash: 'deny', shell: 'deny' }
  return { permission: deny, agent: { plan: { permission: deny } } }
}

/** One line of output, as events. Lines that say nothing give none. */
export function parseLine(agentId: AgentId, runId: string, line: string): Out {
  const out: Out = { events: [], final: null }
  let o: Json | null
  try {
    o = obj(JSON.parse(line))
  } catch {
    return out
  }
  if (!o) return out
  const add = (e: Record<string, unknown> & { type: AgentEvent['type'] }): void => {
    out.events.push({ run_id: runId, agent_id: agentId, ...e } as AgentEvent)
  }
  switch (agentId) {
    case 'antigravity':
      parseAntigravity(o, add, out)
      break
    case 'claude':
    case 'grok':
      parseClaude(agentId, o, add, out)
      break
    case 'codex':
      parseCodex(o, add, out)
      break
    case 'opencode':
      parseOpencode(o, add)
      break
    case 'muse':
      parseMuse(o, add, out)
  }
  return out
}

type Add = (e: Record<string, unknown> & { type: AgentEvent['type'] }) => void

function parseAntigravity(o: Json, add: Add, out: Out): void {
  const event = str(o, 'event')
  if (event === 'init') {
    add({ type: 'session_info', model: str(obj(o.init), 'model'), session_id: str(o, 'conversation_id') })
  } else if (event === 'step_update') {
    const step = obj(o.step_update)
    if (!step) return
    if (str(step, 'step_type') === 'tool') {
      const info = obj(step.tool_info)
      const params = obj(info?.parameters)
      const name = str(step, 'tool_name') ?? str(info, 'name') ?? 'tool'
      const state = str(step, 'state')
      const tool_id = typeof step.step_index === 'number' ? `agy-${step.step_index}` : null
      if (state === 'ACTIVE') add({ type: 'tool_call', name, target: targetOf(params), tool_id, input: inputJson(params) })
      else if (state && ['DONE', 'ERROR', 'FAILED', 'CANCELLED'].includes(state)) {
        const [output, bad] = agyOutput(info?.output)
        add({
          type: 'tool_result', name, tool_id, output, is_error: state !== 'DONE' || bad,
          duration_ms: typeof step.duration_seconds === 'number' && step.duration_seconds >= 0 ? Math.round(step.duration_seconds * 1000) : null
        })
      }
    }
    for (const key of ['thinking_delta', 'thinking']) {
      const t = str(step, key)
      if (t) add({ type: 'thinking', text: t.slice(0, 2500) })
    }
    const text = str(step, 'text_delta')
    if (text) add({ type: 'text_delta', text })
  } else if (event === 'result') {
    const result = obj(o.result)
    const u = obj(result?.usage)
    if (u) {
      const cached = num(u, 'cache_read_tokens')
      add({ type: 'usage', input_tokens: Math.max(0, num(u, 'input_tokens') - cached), output_tokens: num(u, 'output_tokens') + num(u, 'thinking_tokens'), cache_read_tokens: cached, cache_write_tokens: 0, cost_usd: null })
    }
    out.final = str(result, 'response')
    const status = str(result, 'status')
    if (status && status !== 'SUCCESS') add({ type: 'error', message: (str(result, 'error') ?? status).slice(0, 500) })
  }
}

/** agy wraps command output in a header, and only the header states the exit code. */
function agyOutput(v: unknown): [string | null, boolean] {
  if (typeof v !== 'string' || !v.startsWith('Created At:')) return [resultText(v), false]
  const at = v.indexOf('Command output:')
  const header = at < 0 ? v : v.slice(0, at)
  const code = /exited with code (\d+)/.exec(header)?.[1]
  return [resultText(at < 0 ? v : v.slice(at + 15).replace(/^[\r\n]+/, '')), code !== undefined && code !== '0']
}

function parseClaude(agentId: AgentId, o: Json, add: Add, out: Out): void {
  const type = str(o, 'type')
  if (type === 'system' && str(o, 'subtype') === 'init') {
    const model = str(o, 'model')
    add({ type: 'session_info', model: model && model !== 'unknown' ? model : null, session_id: str(o, 'session_id') || null })
  } else if (type === 'stream_event') {
    const ev = obj(o.event)
    if (str(ev, 'type') === 'content_block_start' && str(obj(ev?.content_block), 'type') === 'thinking') return add({ type: 'thinking', text: '' })
    const delta = obj(ev?.delta)
    if (str(delta, 'type') === 'text_delta' && str(delta, 'text')) add({ type: 'text_delta', text: str(delta, 'text') })
    if (str(delta, 'type') === 'thinking_delta' && str(delta, 'thinking')) add({ type: 'thinking', text: str(delta, 'thinking')!.slice(0, 2500) })
  } else if (type === 'assistant') {
    // Text already arrived as deltas; the whole message repeats it
    for (const p of list(obj(o.message)?.content).map(obj)) {
      const kind = str(p, 'type')
      if (kind === 'tool_use' || kind === 'server_tool_use') {
        const input = obj(p!.input)
        add({
          type: 'tool_call', name: str(p, 'name') ?? 'tool', target: targetOf(input, ['description']), tool_id: str(p, 'id'),
          input: inputJson(p!.input), description: str(input, 'description')?.slice(0, 200) ?? null
        })
      } else if (kind === 'web_search_tool_result') {
        add({ type: 'tool_result', name: 'web_search', is_error: str(obj(p!.content), 'type')?.endsWith('_error') ?? false, tool_id: str(p, 'tool_use_id'), output: resultText(p!.content) })
      }
    }
  } else if (type === 'user') {
    for (const p of list(obj(o.message)?.content).map(obj)) {
      if (str(p, 'type') !== 'tool_result') continue
      add({ type: 'tool_result', name: 'tool', is_error: p!.is_error === true, tool_id: str(p, 'tool_use_id'), output: resultText(p!.content) })
    }
  } else if (type === 'result') {
    out.final = str(o, 'result')
    const u = obj(o.usage)
    const total = u ? num(u, 'input_tokens') + num(u, 'output_tokens') + num(u, 'cache_read_input_tokens') : 0
    // Grok prints zeros when it does not know: that is not "free"
    if (u && total > 0) {
      const cost = o.total_cost_usd
      add({
        type: 'usage', input_tokens: num(u, 'input_tokens'), output_tokens: num(u, 'output_tokens'), cache_read_tokens: num(u, 'cache_read_input_tokens'),
        cache_write_tokens: num(u, 'cache_creation_input_tokens'), cost_usd: typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : null
      })
    }
    if (o.is_error === true) {
      const first = list(o.errors).find((e): e is string => typeof e === 'string')
      add({ type: 'error', message: (out.final?.trim() || first || `${agentId === 'grok' ? 'Grok' : 'Claude Code'} reported an error`).slice(0, 500) })
    }
  }
}

function parseCodex(o: Json, add: Add, out: Out): void {
  const kind = str(o, 'type')
  const item = obj(o.item)
  const itype = str(item, 'type')
  if (kind === 'thread.started') return add({ type: 'session_info', model: null, session_id: str(o, 'thread_id') })
  if (kind === 'turn.completed') {
    const u = obj(o.usage)
    if (u) {
      const cached = num(u, 'cached_input_tokens')
      const written = num(u, 'cache_write_input_tokens')
      add({ type: 'usage', input_tokens: Math.max(0, num(u, 'input_tokens') - cached - written), output_tokens: num(u, 'output_tokens'), cache_read_tokens: cached, cache_write_tokens: written, cost_usd: null })
    }
    return
  }
  if (kind === 'turn.failed' || kind === 'error') {
    return add({ type: 'error', message: (str(obj(o.error), 'message') ?? str(o, 'message') ?? 'Codex reported an error').slice(0, 500) })
  }
  if (!item || (kind !== 'item.started' && kind !== 'item.completed')) return
  const done = kind === 'item.completed'
  if (done && itype === 'agent_message') {
    const text = str(item, 'text')
    if (text) {
      add({ type: 'text_delta', text: `${text}\n\n` })
      out.final = text
    }
  } else if (done && itype === 'reasoning') {
    const text = str(item, 'text')
    if (text) add({ type: 'thinking', text: `${text.slice(0, 2500)}\n\n` })
  } else if (done && itype === 'error') {
    const message = str(item, 'message')
    if (message) add({ type: 'notice', message: message.slice(0, 400) })
  } else if (done && itype === 'file_change') {
    list(item.changes).map(obj).forEach((c, n) => {
      const name = `${str(c, 'kind') ?? 'update'} file`
      const tool_id = `${str(item, 'id') ?? 'change'}:${n}`
      add({ type: 'tool_call', name, target: (str(c, 'path') ?? '').slice(0, 300), tool_id })
      add({ type: 'tool_result', name, is_error: str(item, 'status') === 'failed', tool_id })
    })
  } else if (itype && ['command_execution', 'mcp_tool_call', 'web_search', 'collab_tool_call', 'todo_list'].includes(itype)) {
    const tool_id = str(item, 'id')
    let name = 'web_search'
    let target = str(item, 'query') ?? ''
    let input: string | null = null
    if (itype === 'command_execution') {
      name = 'shell'
      target = unwrapShell(str(item, 'command') ?? '')
      if (target.length > 300) input = capped(target, MAX_INPUT)
    } else if (itype === 'mcp_tool_call') {
      name = `mcp__${str(item, 'server') ?? 'server'}__${str(item, 'tool') ?? 'tool'}`
      target = targetOf(obj(item.arguments))
      input = inputJson(item.arguments)
    } else if (itype === 'collab_tool_call') {
      name = str(item, 'tool') ?? 'spawn_agent'
      target = str(item, 'prompt') ?? ''
    } else if (itype === 'todo_list') {
      name = 'todo_list'
      target = ''
      input = inputJson(item.items)
    }
    add({ type: 'tool_call', name, target: target.slice(0, 300), tool_id, input })
    if (done) {
      const error = item.error ?? null
      add({
        type: 'tool_result', name, tool_id,
        is_error: (typeof item.exit_code === 'number' && item.exit_code !== 0) || error !== null || str(item, 'status') === 'failed',
        output: itype === 'command_execution' ? resultText(item.aggregated_output) : resultText(error ? (obj(error)?.message ?? error) : (obj(item.result)?.content ?? item.result))
      })
    }
  }
}

function parseOpencode(o: Json, add: Add): void {
  const type = str(o, 'type')
  const part = obj(o.part)
  const span = (x: Json | null): number | null => {
    const t = obj(x?.time)
    const ms = num(t, 'end') - num(t, 'start')
    return t && ms > 0 ? ms : null
  }
  if (type === 'step_start') return add({ type: 'session_info', model: null, session_id: str(o, 'sessionID') })
  if (type === 'error') {
    const e = obj(o.error)
    return add({ type: 'error', message: (str(e, 'message') ?? str(obj(e?.data), 'message') ?? 'OpenCode reported an error').slice(0, 500) })
  }
  if (!part) return
  const text = str(part, 'text')
  if (type === 'reasoning' && text?.trim()) add({ type: 'thinking', text: text.slice(0, 2500), duration_ms: span(part) })
  else if (type === 'text' && text) add({ type: 'text_delta', text: `${text}\n\n` })
  else if (type === 'tool_use') {
    const name = str(part, 'tool') ?? 'tool'
    const tool_id = str(part, 'callID') ?? str(part, 'id')
    const state = obj(part.state)
    const input = obj(state?.input)
    add({ type: 'tool_call', name, tool_id, target: targetOf(input && 'filePath' in input ? { ...input, path: input.filePath } : input, ['description']), input: inputJson(state?.input), description: str(input, 'description')?.slice(0, 200) ?? null })
    const meta = obj(state?.metadata)
    const exit = (obj(meta?.metadata) ?? meta)?.exit
    const error = state?.error ?? null
    add({
      type: 'tool_result', name, tool_id,
      is_error: (typeof exit === 'number' && exit !== 0) || error !== null || str(state, 'status') === 'error',
      output: resultText(error ? (obj(error)?.message ?? error) : state?.output),
      duration_ms: span(state) ?? span(part)
    })
  } else if (type === 'step_finish') {
    const t = obj(part.tokens)
    const cache = obj(t?.cache)
    if (t) add({ type: 'usage', input_tokens: num(t, 'input'), output_tokens: num(t, 'output') + num(t, 'reasoning'), cache_read_tokens: num(cache, 'read'), cache_write_tokens: num(cache, 'write'), cost_usd: num(part, 'cost') > 0 ? num(part, 'cost') : null })
  }
}

function parseMuse(o: Json, add: Add, out: Out): void {
  const type = str(o, 'payload_type')
  const p = obj(o.payload)
  if (type === 'run.output.delta') {
    const text = str(p, 'text')
    if (text) add({ type: 'text_delta', text })
  } else if (type === 'task.lifecycle.side_effect_intent') {
    const op = str(obj(p?.event), 'operation')
    if (op?.startsWith('tool:')) add({ type: 'tool_call', name: op.slice(5), target: '' })
  } else if (type === 'tool.result') {
    const outcome = str(obj(p?.correlation_facts), 'outcome')
    add({ type: 'tool_result', name: 'tool', is_error: p?.is_error === true || (p?.error ?? null) !== null || (outcome !== null && outcome !== 'success'), output: resultText(p?.output ?? p?.content ?? p?.result) })
  } else if (type === 'run.terminal.completed') {
    out.final = str(p, 'text')
  } else if (type?.startsWith('run.terminal.')) {
    add({ type: 'error', message: (str(p, 'reason') ?? str(p, 'message') ?? 'Muse did not finish').slice(0, 500) })
  }
}
