import { createRequire } from 'module'

/** What to start, after Windows has had its say. */
export interface Launch {
  file: string
  args: string[]
  /** The arguments are one command line already escaped for cmd.exe: pass them as they are. */
  verbatim: boolean
}

const req = createRequire(import.meta.url)

/**
 * On Windows a program installed with npm is a .cmd shim, which neither spawn (Node 20 and later)
 * nor node-pty can start by itself: it goes through cmd.exe, with every argument escaped so that
 * nothing in it runs as a command (cross-spawn's rules). cmd.exe cannot carry a line break in an
 * argument at all, so those become spaces. Everything else, and every other system, is unchanged.
 */
export function launchable(file: string, args: string[], platform: NodeJS.Platform = process.platform): Launch {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args, verbatim: false }
  const flat = args.map((a) => a.replace(/\r?\n|\r/g, ' '))
  const escape = req('cross-spawn/lib/util/escape') as { batchCommand: (a: string) => string; batchArgument: (a: string) => string }
  // As cross-spawn does it for a batch file, after BatBadBut: double quotes keep cmd's special characters literal,
  // /e:on for its %cd:~,% trick, /v:off so !VAR! is never expanded
  const line = [escape.batchCommand(file), ...flat.map((a) => escape.batchArgument(a))].join(' ')
  return { file: process.env.ComSpec || process.env.comspec || 'cmd.exe', args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${line}"`], verbatim: true }
}

/** The shell for the terminal when the person has none set. */
export function defaultShell(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'powershell.exe'
  return process.env.SHELL || '/bin/bash'
}
