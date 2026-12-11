import { spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import type { AgentEvent, AgentSend } from '@shared/agent'
import { BRIEFING, READ_ONLY_NOTE } from '@shared/agent-briefing'
import { buildLaunch, parseLine } from './agent-adapters'
import { launchable } from './win-launch'

const MAX_LINE = 8 * 1024 * 1024
const MAX_PROMPT = 100_000
const STOP_AFTER_MS = 2500

export interface AgentRun extends AgentSend {
  binary: string
  cwd: string | null
  proxyPath: string
  mcpUrl: string
  notebookName: string
  /** The cell being pointed at, if any. */
  cell: { number: number; source: string } | null
}

/** What the agent is told, once per run: who it is, what came before, what is asked. */
export function composePrompt(r: AgentRun): string {
  // Carrying on in its own session: it already has the briefing and the earlier turns
  const parts = r.resume ? [] : [BRIEFING, `The open notebook is ${JSON.stringify(r.notebookName)}.`]
  if (r.mode === 'ask') parts.push(READ_ONLY_NOTE)
  if (r.history.length && !r.resume) {
    const turns = r.history.slice(-8).map((h) => `Person: ${h.prompt || '(opened the chat)'}\n${h.agentId}: ${h.answer.slice(0, 2500)}`)
    parts.push(`The conversation so far, oldest first. You may be taking over from another agent.\n${turns.join('\n\n')}`)
  }
  if (r.cell) parts.push(`The person is pointing at cell ${r.cell.number} (cellId ${r.cellId}):\n${r.cell.source.slice(0, 6000)}`)
  parts.push(
    r.opening && !r.prompt
      ? 'This is the start. Follow "How to start" now: read the notebook, then either ask what to make or say what it is and wait.'
      : `${r.opening ? 'Read the notebook first. Then do what the person asks.\n\n' : ''}The person says:\n${r.prompt}`
  )
  // No program can be given a NUL in its arguments
  return parts.join('\n\n').replaceAll('\0', '').slice(0, MAX_PROMPT)
}

/** One agent run at a time, read as a stream of events. */
export class AgentChat extends EventEmitter {
  private child: ChildProcess | null = null
  private cancelled = false
  private runId: string | null = null

  get running(): boolean {
    return this.child !== null
  }

  send(r: AgentRun): void {
    if (this.child) throw new Error('An agent is already working. Stop it first.')
    const dir = mkdtempSync(join(tmpdir(), 'tundra-agent-'))
    const mcpConfigPath = join(dir, 'mcp.json')
    const url = r.mcpUrl
    writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { 'tundra-notebook': { command: 'node', args: [r.proxyPath, '--url', url] } } }), { mode: 0o600 })
    const launch = buildLaunch({ agentId: r.agentId, model: r.model, prompt: composePrompt(r), mode: r.mode, resume: r.resume, mcpConfigPath, proxyPath: r.proxyPath, mcpUrl: url })
    const emit = (e: Record<string, unknown> & { type: AgentEvent['type'] }): void => {
      this.emit('event', { run_id: r.runId, agent_id: r.agentId, ...e } as AgentEvent)
    }

    this.cancelled = false
    this.runId = r.runId
    // Its own group, so stopping it also stops what it started
    let child: ChildProcess
    try {
      // A .cmd shim on Windows goes through cmd.exe, escaped
      const l = launchable(r.binary, launch.args)
      child = spawn(l.file, l.args, {
        windowsVerbatimArguments: l.verbatim,
        cwd: r.cwd ?? homedir(),
        env: { ...process.env, ...launch.env, TUNDRA_MCP_URL: url },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true
      })
    } catch (err) {
      rmSync(dir, { recursive: true, force: true })
      this.runId = null
      throw err
    }
    this.child = child
    emit({ type: 'started' })

    let final = ''
    let streamed = ''
    let ended = false
    let lastError = ''
    const finish = (code: number, message?: string): void => {
      if (ended) return
      ended = true
      if (message) emit({ type: 'error', message })
      rmSync(dir, { recursive: true, force: true })
      this.child = null
      this.runId = null
      emit({ type: 'finished', exit_code: code, final_text: streamed.trim() ? '' : final, cancelled: this.cancelled })
    }
    child.on('error', (err) => finish(-1, `${r.binary} could not be started. ${err.message}`))
    child.on('close', (code) => {
      flush()
      // Helpers it left behind would outlive the run
      this.signal(child, 'SIGTERM')
      finish(code ?? -1, code !== 0 && !this.cancelled && lastError && !streamed.trim() ? lastError : undefined)
    })

    let buffer = ''
    const take = (line: string): void => {
      const { events, final: f } = parseLine(r.agentId, r.runId, line)
      if (f) final = f
      for (const e of events) {
        if (e.type === 'text_delta') streamed += e.text
        this.emit('event', e)
      }
    }
    const flush = (): void => {
      if (buffer.trim()) take(buffer)
      buffer = ''
    }
    child.stdout!.setEncoding('utf8').on('data', (d: string) => {
      buffer += d
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      if (buffer.length > MAX_LINE) buffer = ''
      for (const line of lines) if (line.trim()) take(line)
    })
    child.stderr!.setEncoding('utf8').on('data', (d: string) => {
      const line = d.trim().split('\n').at(-1)?.trim() ?? ''
      // Progress chatter stays out of the log; it matters only if the run fails
      if (line && !line.startsWith('{')) lastError = line.slice(0, 400)
    })
  }

  cancel(runId: string): void {
    const child = this.child
    if (!child || this.runId !== runId) return
    this.cancelled = true
    this.signal(child, 'SIGTERM')
    setTimeout(() => this.child === child && this.signal(child, 'SIGKILL'), STOP_AFTER_MS).unref()
  }

  dispose(): void {
    if (!this.child) return
    this.cancelled = true
    this.signal(this.child, 'SIGKILL')
  }

  private signal(child: ChildProcess, signal: NodeJS.Signals): void {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal)
      else child.kill(signal)
    } catch {
      // The group is gone already
    }
  }
}

