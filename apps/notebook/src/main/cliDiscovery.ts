import { execFile } from 'child_process'
import { accessSync, constants, promises as fs, statSync } from 'fs'
import { homedir } from 'os'
import { delimiter, join } from 'path'
import { promisify } from 'util'
import type { DiscoveredCLI } from '@shared/types'
import { launchable } from './services/win-launch'

const execFileAsync = promisify(execFile)

interface CliCandidate {
  id: string
  name: string
  command: string
  iconSlug: string
  description: string
  mcpHookStyle: DiscoveredCLI['mcpHookStyle']
  /** For CLIs that only learn about a server through their own settings. */
  connect: { args: string[]; file: string } | null
}

const KNOWN_CLIS: CliCandidate[] = [
  { id: 'claude', name: 'Claude Code', command: 'claude', iconSlug: 'claude', description: 'Anthropic coding agent', mcpHookStyle: 'claude', connect: null },
  { id: 'codex', name: 'Codex', command: 'codex', iconSlug: 'codex', description: 'OpenAI coding agent', mcpHookStyle: 'codex', connect: null },
  {
    id: 'antigravity', name: 'Antigravity', command: 'agy', iconSlug: 'antigravity', description: 'Google coding agent', mcpHookStyle: 'generic',
    connect: { args: ['mcp', 'add', 'tundra-notebook', 'node'], file: '.gemini/config/mcp_config.json' }
  },
  {
    id: 'opencode', name: 'OpenCode', command: 'opencode', iconSlug: 'opencode', description: 'Open coding agent', mcpHookStyle: 'opencode',
    connect: { args: ['mcp', 'add', '--global', 'tundra-notebook', '--', 'node'], file: '.config/opencode/opencode.json' }
  },
  {
    id: 'muse', name: 'Muse', command: 'muse', iconSlug: 'muse', description: 'Meta coding agent', mcpHookStyle: 'generic',
    connect: { args: ['mcp', 'add', 'tundra-notebook', '--user', '--', 'node'], file: '.config/muse/settings.json' }
  },
  {
    id: 'grok', name: 'Grok', command: 'grok', iconSlug: 'grok', description: 'xAI coding agent', mcpHookStyle: 'generic',
    connect: { args: ['mcp', 'add', 'tundra-notebook', 'node'], file: '.grok/config.toml' }
  },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini', iconSlug: 'googlegemini', description: 'Google Gemini agent', mcpHookStyle: 'gemini', connect: null },
  { id: 'aider', name: 'Aider', command: 'aider', iconSlug: 'python', description: 'Pair programming in the terminal', mcpHookStyle: 'generic', connect: null },
  { id: 'ollama', name: 'Ollama', command: 'ollama', iconSlug: 'ollama', description: 'Local model runner', mcpHookStyle: 'generic', connect: null }
]

const EXTRA_DIRS = [
  '.local/bin', '.local/npm/bin', '.npm-global/bin', '.bun/bin', '.cargo/bin', '.volta/bin', 'go/bin', 'bin',
  '.local/share/pnpm', '.opencode/bin', '.grok/bin', '.claude/local'
]

function runs(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (process.platform !== 'win32') accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** A desktop launcher gives apps a shorter PATH than a terminal has. */
function resolveExecutable(cmd: string): string | null {
  const dirs = [
    ...(process.env.PATH ?? '').split(delimiter),
    ...EXTRA_DIRS.map((d) => join(homedir(), d)),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ].filter(Boolean)
  const names = process.platform === 'win32' ? [`${cmd}.exe`, `${cmd}.cmd`, cmd] : [cmd]
  for (const dir of new Set(dirs)) for (const n of names) if (runs(join(dir, n))) return join(dir, n)
  return null
}

const configHome = (file: string): string =>
  file.startsWith('.config/') && process.env.XDG_CONFIG_HOME
    ? join(process.env.XDG_CONFIG_HOME, file.slice(8))
    : join(homedir(), file)

/** Connected when its settings name the proxy this app would add. */
async function isConnected(item: CliCandidate, proxyPath: string): Promise<boolean> {
  if (!item.connect) return item.mcpHookStyle === 'claude' || item.mcpHookStyle === 'codex'
  const raw = await fs.readFile(configHome(item.connect.file), 'utf8').catch(() => '')
  return raw.includes('tundra-notebook') && (raw.includes(proxyPath) || raw.includes(JSON.stringify(proxyPath).slice(1, -1)))
}

/** The exact command that connects a CLI, so the person can see it first. */
export function connectCommand(id: string, proxyPath: string): { command: string; args: string[] } | null {
  const item = KNOWN_CLIS.find((c) => c.id === id)
  return item?.connect ? { command: item.command, args: [...item.connect.args, proxyPath] } : null
}

export async function connectCli(id: string, proxyPath: string): Promise<void> {
  const c = connectCommand(id, proxyPath)
  const path = c && resolveExecutable(c.command)
  if (!c || !path) throw new Error('That agent cannot be connected.')
  try {
    const l = launchable(path, c.args)
    await execFileAsync(l.file, l.args, { timeout: 30_000, cwd: homedir(), windowsVerbatimArguments: l.verbatim, windowsHide: true })
  } catch (err) {
    const e = err as { stderr?: string; message: string }
    throw new Error((e.stderr?.trim().split('\n').at(-1) || e.message).slice(0, 300))
  }
}

/** Looked up here, so the interface never names a program to run. */
export function cliPath(id: string): string | null {
  const item = KNOWN_CLIS.find((c) => c.id === id)
  return item ? resolveExecutable(item.command) : null
}

async function getVersion(binPath: string): Promise<string> {
  try {
    const l = launchable(binPath, ['--version'])
    const { stdout } = await execFileAsync(l.file, l.args, { timeout: 2500, windowsVerbatimArguments: l.verbatim, windowsHide: true })
    return stdout.trim().split('\n')[0]?.slice(0, 48) || 'installed'
  } catch {
    return 'installed'
  }
}

export async function discoverInstalledClis(proxyPath: string): Promise<DiscoveredCLI[]> {
  return Promise.all(
    KNOWN_CLIS.map(async ({ connect, ...item }): Promise<DiscoveredCLI> => {
      const path = resolveExecutable(item.command)
      const found = { ...item, needsConnect: connect !== null }
      if (!path) return { ...found, path: '', version: '', available: false, connected: false }
      const [version, connected] = await Promise.all([getVersion(path), isConnected({ connect, ...item }, proxyPath)])
      return { ...found, path, version, available: true, connected }
    })
  )
}
