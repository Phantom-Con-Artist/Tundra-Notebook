#!/usr/bin/env node
/**
 * Tundra Notebook - Stdio-to-HTTP MCP Proxy
 * Allows any CLI agent that expects a stdio MCP server to connect seamlessly
 * to Tundra Notebook's live inbuilt HTTP MCP server without user setup.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Agents added through their own settings may start this without Tundra's environment. */
function savedUrl() {
  try {
    return readFileSync(join(homedir(), '.tundra-notebook', 'mcp-url'), 'utf8').trim()
  } catch {
    return ''
  }
}

const urlArgIndex = process.argv.indexOf('--url')
const targetUrl =
  (urlArgIndex !== -1 && process.argv[urlArgIndex + 1]) ||
  process.env.TUNDRA_MCP_URL ||
  savedUrl()

if (!targetUrl) {
  process.stderr.write('Tundra is not running.\n')
  process.exit(1)
}

let buffer = ''
let sessionId = null
/** What is being sent until there is a session to join. */
let first = null

const say = (message) => process.stdout.write(JSON.stringify(message) + '\n')

/** Only whole JSON messages may reach the agent; anything else would break its stream. */
function pass(payload, waiting) {
  let message
  try {
    message = JSON.parse(payload)
  } catch {
    return
  }
  // An error without an id is nobody's answer, and agents hang up on it; the question itself is answered by send()
  if (message?.error && message.id == null) return
  say(message)
  // Progress and requests from Tundra are not answers
  for (const m of [message].flat()) if (m && m.method === undefined) waiting.delete(m.id)
}

async function send(line) {
  /** Questions without an answer yet; a message may hold several. */
  let waiting
  let message
  try {
    message = JSON.parse(line)
    waiting = new Set([message].flat().filter((m) => m && m.method !== undefined && m.id != null).map((m) => m.id))
  } catch {
    say({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  if (!sessionId && message?.method === 'server/discover') {
    // Newer agents ask this first, and go on to initialize only when told the method is unknown
    if (message.id != null) say({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
    return
  }
  // Nobody to notify before there is a session
  if (!sessionId && message?.method !== undefined && message.id == null) return
  try {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
    if (sessionId) headers['mcp-session-id'] = sessionId
    const res = await fetch(targetUrl, { method: 'POST', headers, body: line })
    sessionId = res.headers.get('mcp-session-id') ?? sessionId
    if (res.ok && (res.status === 202 || res.status === 204 || !waiting.size)) return void (await res.text())
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream') && res.body) {
      // Passed on as it comes, so progress reaches the agent while a cell still runs
      const decoder = new TextDecoder()
      let rest = ''
      const line_ = (l) => {
        if (l.startsWith('data:')) pass(l.slice(5).trim(), waiting)
      }
      for await (const chunk of res.body) {
        rest += decoder.decode(chunk, { stream: true })
        const lines = rest.split('\n')
        rest = lines.pop() ?? ''
        lines.forEach(line_)
      }
      line_(rest)
    } else {
      pass((await res.text()).trim(), waiting)
    }
    if (waiting.size) throw new Error(`Tundra answered ${res.status}`)
  } catch (err) {
    process.stderr.write(`Tundra MCP proxy error: ${err?.message || err}\n`)
    for (const id of waiting) say({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Tundra could not be reached.' } })
  }
}

function take(line) {
  const trimmed = line.trim()
  if (!trimmed) return
  // A long run must not hold up what comes after it, so only messages until a session exists are waited for
  if (sessionId && !first) return void send(trimmed)
  const turn = (first ?? Promise.resolve()).then(() => {
    const sent = send(trimmed)
    return sessionId && !/"method"\s*:\s*"(initialize|notifications\/)/.test(trimmed) ? undefined : sent
  })
  first = turn
  // Only once nothing is left in line may a message go straight through
  void turn.then(() => first === turn && (first = null))
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  lines.forEach(take)
})
process.stdin.on('end', () => take(buffer))
