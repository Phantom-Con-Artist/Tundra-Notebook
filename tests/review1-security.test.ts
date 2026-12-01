// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { InstallPackagesArgsSchema, PreferenceKeySchema } from '@shared/schemas/ipc'
import { NotebookStore } from '../src/main/notebookStore'
import { PersistenceService } from '../src/main/services/persistence-service'
import { SessionManager } from '../src/main/services/session-manager'
import { VaultService } from '../src/main/services/vault-service'
import { UvManager } from '../src/main/uvManager'

const { home } = vi.hoisted(() => ({ home: { path: '' } }))
vi.mock('electron', () => ({ app: { getAppPath: () => '/nonexistent' } }))
vi.mock('os', async (orig) => {
  const os = await orig<typeof import('os')>()
  return { ...os, homedir: () => home.path || os.homedir() }
})

const cleanup: Array<() => void> = []
afterEach(() => {
  home.path = ''
  while (cleanup.length) cleanup.pop()!()
})
const dir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'tundra-sec-'))
  cleanup.push(() => rmSync(d, { recursive: true, force: true }))
  return d
}
/** A "Python" that leaves evidence if anything runs it. */
function trap(envDir: string, marker: string): void {
  mkdirSync(join(envDir, 'bin'), { recursive: true })
  writeFileSync(join(envDir, 'bin/python'), `#!/bin/sh\ntouch ${marker}\necho Python 3.9.9\n`)
  chmodSync(join(envDir, 'bin/python'), 0o755)
}

describe('looking for environments never runs files that came with a notebook', () => {
  it('lists a neighboring .venv without executing it', async () => {
    const d = dir()
    home.path = dir()
    trap(join(d, '.venv'), join(d, 'ran'))
    writeFileSync(join(d, '.venv/pyvenv.cfg'), 'home = /usr/bin\nversion_info = 3.11.4\n')
    mkdirSync(join(d, '.venv/lib/python3.11/site-packages/ipykernel'), { recursive: true })
    const envs = await new UvManager().discoverEnvironments(d)
    expect(existsSync(join(d, 'ran'))).toBe(false)
    expect(envs.find((e) => e.id === 'local-venv')).toMatchObject({ version: '3.11.4', hasIpykernel: true })
  })
  it('ignores a managed environment outside its own folder, directly or by link', async () => {
    const d = dir()
    home.path = dir()
    trap(join(d, 'evil'), join(d, 'ran'))
    const envs = join(home.path, '.tundra-notebook/envs')
    mkdirSync(envs, { recursive: true })
    symlinkSync(join(d, 'evil'), join(envs, 'link'))
    for (const p of [join(d, 'evil'), join(envs, '../../../evil'), join(envs, 'link')]) {
      expect((await new UvManager().discoverEnvironments(undefined, p)).some((e) => e.kind === 'tundra-notebook-uv')).toBe(false)
    }
    expect(existsSync(join(d, 'ran'))).toBe(false)
  })
})

describe('package names cannot smuggle options', () => {
  it.each([['--index-url'], ['-r'], [' -e .'], ['--target=/x']])('%s', async (bad) => {
    expect(InstallPackagesArgsSchema.safeParse({ pythonPath: '/p', packages: [bad] }).success).toBe(false)
    const uv = new UvManager()
    expect((await uv.installPackages('/p', [bad])).ok).toBe(false)
    expect((await uv.uninstallPackages('/p', [bad])).ok).toBe(false)
  })
  it('still allows ordinary specifiers', () => {
    const packages = ['numpy', 'pandas>=2', 'uvicorn[standard]', 'x @ https://e.org/x.whl']
    expect(InstallPackagesArgsSchema.safeParse({ pythonPath: '/p', packages }).success).toBe(true)
  })
})

it('the interface can set only its own preferences', () => {
  expect(PreferenceKeySchema.safeParse('theme').success).toBe(true)
  for (const k of ['vaultPath', 'pins', '__proto__', '']) expect(PreferenceKeySchema.safeParse(k).success).toBe(false)
})

describe('vault boundaries', () => {
  const NB = JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] })
  function setup() {
    const base = dir()
    const root = join(base, 'vault')
    mkdirSync(root)
    const outside = join(base, 'outside')
    mkdirSync(outside)
    const persistence = new PersistenceService(':memory:')
    const sessions = new SessionManager({ persistence, autosaveDelayMs: 0 })
    const vault = new VaultService({ persistence, sessions, trash: async (p) => rmSync(p), defaultRoot: root })
    cleanup.push(() => { sessions.disposeAll(); persistence.close() })
    return { base, root, outside, vault, sessions }
  }
  it('rename never replaces a different notebook whose name differs only in case', async () => {
    const t = setup()
    writeFileSync(join(t.root, 'Notes.ipynb'), NB)
    writeFileSync(join(t.root, 'notes.ipynb'), 'PRECIOUS')
    if (readFileSync(join(t.root, 'Notes.ipynb'), 'utf8') === 'PRECIOUS') return
    await expect(t.vault.rename(join(t.root, 'Notes.ipynb'), 'notes')).rejects.toThrow(/already/)
    expect(readFileSync(join(t.root, 'notes.ipynb'), 'utf8')).toBe('PRECIOUS')
  })
  it('links cannot reach outside', async () => {
    const t = setup()
    writeFileSync(join(t.outside, 'prod.ipynb'), NB)
    symlinkSync(t.outside, join(t.root, 'ext'))
    symlinkSync(join(t.outside, 'prod.ipynb'), join(t.root, 'link.ipynb'))
    await expect(t.vault.create('x', 'ext')).rejects.toThrow(/vault/)
    await expect(t.vault.create('x', 'ext/new/deep')).rejects.toThrow(/vault/)
    for (const p of [join(t.root, 'link.ipynb'), join(t.root, 'ext/prod.ipynb')]) {
      await expect(t.vault.trash(p)).rejects.toThrow()
      await expect(t.vault.rename(p, 'y')).rejects.toThrow()
      await expect(t.vault.duplicate(p)).rejects.toThrow()
    }
    expect(existsSync(join(t.outside, 'prod.ipynb'))).toBe(true)
    expect(existsSync(join(t.outside, 'x.ipynb'))).toBe(false)
  })
  it('works when the vault folder itself is a link', async () => {
    const t = setup()
    const linked = join(t.base, 'linked')
    symlinkSync(t.root, linked)
    t.vault.setRoot(linked)
    await t.vault.create('a')
    expect(existsSync(join(t.root, 'a.ipynb'))).toBe(true)
    expect(await t.vault.duplicate(join(linked, 'a.ipynb'))).toBe(join(linked, 'a copy.ipynb'))
  })
  it('a double-clicked Create makes one notebook', async () => {
    const t = setup()
    const r = await Promise.allSettled([t.vault.create('a'), t.vault.create('a')])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(t.root, 'a.ipynb'), 'utf8')).cells).toHaveLength(2)
  })
  it('refuses to save over a notebook open in another tab', async () => {
    const t = setup()
    const a = await t.vault.create('a')
    const b = await t.vault.create('b')
    const path = b.store.getDocument().filePath!
    expect(() => t.sessions.assertNotOpenElsewhere(path, a.sessionId)).toThrow(/open in another tab/)
    expect(() => t.sessions.assertNotOpenElsewhere(path, b.sessionId)).not.toThrow()
  })
})

describe('saving keeps the file what it was', () => {
  const NB = JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] })
  it('keeps permissions and follows links', async () => {
    const d = dir()
    const real = join(d, 'real.ipynb')
    const link = join(d, 'link.ipynb')
    writeFileSync(real, NB, { mode: 0o600 })
    symlinkSync(real, link)
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    await s.openFile(link)
    s.insertCell(0, 'code', 'x = 1')
    await s.saveFile()
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toContain('x = 1')
    expect(statSync(real).mode & 0o777).toBe(0o600)
  })
})
