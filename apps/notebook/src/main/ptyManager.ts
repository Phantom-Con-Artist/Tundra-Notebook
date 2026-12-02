import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { existsSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { app } from 'electron'
import * as pty from 'node-pty'
import { BRIEFING } from '@shared/agent-briefing'
import { defaultShell, launchable } from './services/win-launch'

/** The first thing an agent does in a terminal. */
const OPENING =
  'Use the tundra-notebook tools. Call tundra_read_notebook first. If the notebook is empty, ask me what I want to make. Otherwise say in a sentence or two what it is and what state it is in, then wait for me.'

export interface LaunchCliOptions {
  cli: { id: string; path: string } | 'shell'
  mcpUrl: string
  notebookPath: string | null
  notebookName: string
  cwd?: string
}

export class PtyManager extends EventEmitter {
  private activePty: pty.IPty | null = null
  private configPath: string | null = null

  private getStdioProxyPath(): string {
    const prodPath = join(process.resourcesPath || '', 'mcp', 'stdio-proxy.mjs')
    if (existsSync(prodPath)) return prodPath
    return join(app.getAppPath(), 'resources', 'mcp', 'stdio-proxy.mjs')
  }

  private buildMcpConfigFile(mcpUrl: string): string {
    const proxyPath = this.getStdioProxyPath()
    const configPath = join(tmpdir(), `tundra-mcp-${randomUUID()}.json`)
    const payload = {
      mcpServers: {
        'tundra-notebook': {
          command: 'node',
          args: [proxyPath, '--url', mcpUrl]
        }
      }
    }
    writeFileSync(configPath, JSON.stringify(payload, null, 2), { mode: 0o600, flag: 'wx' })
    this.configPath = configPath
    return configPath
  }

  launch(options: LaunchCliOptions): void {
    this.kill()

    const workingDir =
      options.cwd ||
      (options.notebookPath ? dirname(options.notebookPath) : process.cwd())

    const proxyPath = this.getStdioProxyPath()
    const mcpConfigPath = this.buildMcpConfigFile(options.mcpUrl)

    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      TERM: 'xterm-256color',
      TUNDRA_MCP_URL: options.mcpUrl,
      TUNDRA_MCP_CONFIG: mcpConfigPath,
      TUNDRA_MCP_STDIO_PROXY: proxyPath,
      TUNDRA_NOTEBOOK_NAME: options.notebookName,
      TUNDRA_NOTEBOOK_PATH: options.notebookPath || ''
    }

    let command = defaultShell()
    let args: string[] = []

    if (options.cli !== 'shell') {
      command = options.cli.path
      switch (options.cli.id) {
        case 'claude':
          args = ['--mcp-config', mcpConfigPath, '--append-system-prompt', BRIEFING, '--', OPENING]
          break
        case 'codex':
          args = [
            '-c', `mcp_servers.tundra-notebook.command="node"`,
            '-c', `mcp_servers.tundra-notebook.args=${JSON.stringify([proxyPath, '--url', options.mcpUrl])}`,
            '--', OPENING
          ]
          break
        // These learn about the server from their own settings, and its instructions from the server
        case 'antigravity':
          args = [`--prompt-interactive=${OPENING}`]
          break
        case 'grok':
        case 'muse':
          args = ['--', OPENING]
      }
    }

    // On Windows node-pty takes an escaped command line as one string, which a .cmd shim needs
    const l = launchable(command, args)
    const child = pty.spawn(l.file, l.verbatim ? l.args.join(' ') : l.args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: workingDir,
      env
    })

    this.activePty = child

    // A replaced agent's last words must not end or write over the new one
    child.onData((data) => {
      if (this.activePty === child) this.emit('data', data)
    })
    child.onExit(({ exitCode }) => {
      if (this.activePty !== child) return
      this.activePty = null
      this.emit('exit', exitCode)
    })
  }

  write(data: string): void {
    this.activePty?.write(data)
  }

  resize(cols: number, rows: number): void {
    if (cols > 0 && rows > 0) {
      this.activePty?.resize(cols, rows)
    }
  }

  kill(): void {
    if (this.configPath) rmSync(this.configPath, { force: true })
    this.configPath = null
    if (this.activePty) {
      try {
        this.activePty.kill()
      } catch {
        // ignore
      }
      this.activePty = null
    }
  }
}
