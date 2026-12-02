import { describe, expect, it } from 'vitest'
import { defaultShell, launchable } from '../src/main/services/win-launch'

describe('starting programs on Windows', () => {
  it('a .cmd shim goes through cmd.exe, with nothing in its arguments able to run', () => {
    const l = launchable('C:\\Users\\a b\\AppData\\Roaming\\npm\\codex.cmd', ['-c', 'x="node"', '--', 'Read & run | all > out'], 'win32')
    expect(l.verbatim).toBe(true)
    expect(l.file).toMatch(/cmd\.exe$/i)
    expect(l.args.slice(0, 5)).toEqual(['/d', '/e:on', '/v:off', '/s', '/c'])
    const line = l.args[5]
    // The program quoted as one name; each argument in double quotes, its own quotes doubled
    expect(line).toBe('""C:\\Users\\a b\\AppData\\Roaming\\npm\\codex.cmd" "-c" "x=""node""" "--" "Read & run | all > out""')
  })
  it('a line break becomes a space, since cmd.exe cannot carry one', () => {
    expect(launchable('claude.cmd', ['first\nsecond'], 'win32').args[5]).toContain('"first second"')
  })
  it('%VAR% is not expanded', () => {
    expect(launchable('a.cmd', ['%PATH%'], 'win32').args[5]).toContain('%%cd:~,%PATH%%cd:~,%')
  })
  it('an .exe, and every other system, start as they are', () => {
    expect(launchable('C:\\x\\claude.exe', ['a\nb'], 'win32')).toEqual({ file: 'C:\\x\\claude.exe', args: ['a\nb'], verbatim: false })
    expect(launchable('/usr/bin/codex.cmd', ['x'], 'linux')).toEqual({ file: '/usr/bin/codex.cmd', args: ['x'], verbatim: false })
  })
  it('the terminal has a shell on Windows', () => {
    expect(defaultShell('win32')).toBe('powershell.exe')
  })
})
