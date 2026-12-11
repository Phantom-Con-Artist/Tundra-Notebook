import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PersistenceService } from '../src/main/services/persistence-service'
import { SessionManager } from '../src/main/services/session-manager'
import { VaultService } from '../src/main/services/vault-service'

const cleanup: Array<() => void> = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})
function setup() {
  const base = mkdtempSync(join(tmpdir(), 'tundra-vault-'))
  const root = join(base, 'vault')
  const persistence = new PersistenceService(':memory:')
  persistence.setPreference('vaultPath', root)
  const sessions = new SessionManager({ persistence, autosaveDelayMs: 0 })
  const trash = vi.fn(async (p: string) => rmSync(p))
  const vault = new VaultService({ persistence, sessions, trash, defaultRoot: root })
  cleanup.push(() => { sessions.disposeAll(); persistence.close(); rmSync(base, { recursive: true, force: true }) })
  const put = (rel: string, cells: object[] = [], raw?: string): string => {
    const p = join(root, rel)
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, raw ?? JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells }))
    return p
  }
  const names = async () => (await vault.list()).notebooks.map((n) => n.name)
  return { base, root, persistence, sessions, trash, vault, put, names }
}
const code = (source: string, over = {}) => ({ cell_type: 'code', source, metadata: {}, outputs: [], execution_count: null, ...over })
const md = (source: string) => ({ cell_type: 'markdown', source, metadata: {} })

describe('listing', () => {
  it('does not create the folder just by looking', async () => {
    const t = setup()
    expect(await t.vault.list()).toMatchObject({ rootExists: false, notebooks: [] })
    expect(existsSync(t.root)).toBe(false)
  })

  it('finds nested notebooks and summarizes them', async () => {
    const t = setup()
    t.put('a/melt.ipynb', [
      md('intro\n# **Glacier** melt'),
      code('import x\ny = 1', { execution_count: 3 }),
      code('1/0', { execution_count: 4, outputs: [{ output_type: 'error', ename: 'E', evalue: '', traceback: [] }] }),
      code('z')
    ])
    const [n] = (await t.vault.list()).notebooks
    expect(n).toMatchObject({
      name: 'melt', folder: 'a', inVault: true, title: 'Glacier melt', codeCells: 3, textCells: 1,
      layers: ['text', 'ran', 'error', 'unrun'], unreadable: false
    })
    expect(n.preview).toContain('import x')
  })

  it('skips hidden, checkpoint, environment folders and links out of the vault', async () => {
    const t = setup()
    for (const p of ['.ipynb_checkpoints/x.ipynb', '.hidden/x.ipynb', 'node_modules/x.ipynb', '.venv/x.ipynb', 'venv/x.ipynb', '.x.ipynb', 'notes.txt']) t.put(p)
    mkdirSync(join(t.base, 'outside'))
    writeFileSync(join(t.base, 'outside/secret.ipynb'), '{}')
    symlinkSync(join(t.base, 'outside'), join(t.root, 'link'))
    t.put('ok.ipynb')
    expect(await t.names()).toEqual(['ok'])
  })

  it('shows damaged files instead of failing', async () => {
    const t = setup()
    t.put('bad.ipynb', [], 'not json')
    t.put('odd.ipynb', [], '{"cells": [null, 5, {"cell_type":"code","source":7}]}')
    const list = (await t.vault.list()).notebooks
    expect(list.find((n) => n.name === 'bad')).toMatchObject({ unreadable: true })
    expect(list).toHaveLength(2)
  })

  it('includes recent notebooks from elsewhere, and says when they are gone', async () => {
    const t = setup()
    const p = join(t.base, 'else.ipynb')
    writeFileSync(p, JSON.stringify({ cells: [] }))
    t.persistence.upsertRecentNotebook(p, 'else.ipynb')
    expect((await t.vault.list()).notebooks[0]).toMatchObject({ name: 'else', inVault: false, missing: false, folder: t.base })
    rmSync(p)
    expect((await t.vault.list()).notebooks[0]).toMatchObject({ missing: true })
    await t.vault.forget(p)
    expect(await t.names()).toEqual([])
  })

  it('notices changes to a file it already summarized', async () => {
    const t = setup()
    const p = t.put('a.ipynb', [md('# One')])
    expect((await t.vault.list()).notebooks[0].title).toBe('One')
    writeFileSync(p, JSON.stringify({ cells: [md('# Another title')] }))
    expect((await t.vault.list()).notebooks[0].title).toBe('Another title')
  })
})

describe('managing', () => {
  it('creates a saved notebook, making the folder, and never overwrites', async () => {
    const t = setup()
    const s = await t.vault.create('Field notes')
    const p = join(t.root, 'Field notes.ipynb')
    expect(s.store.getDocument()).toMatchObject({ filePath: p, dirty: false })
    expect(JSON.parse(readFileSync(p, 'utf8')).cells[0].source.join('')).toBe('# Field notes')
    await expect(t.vault.create('Field notes')).rejects.toThrow(/already/)
    await t.vault.create('sub', 'deep/er')
    expect(existsSync(join(t.root, 'deep/er/sub.ipynb'))).toBe(true)
  })

  it.each(['', '  ', '../x', 'a/b', 'a\\b', '.hidden', 'x\0y', 'a:b', 'x'.repeat(200)])('rejects the name %j', async (n) => {
    await expect(setup().vault.create(n)).rejects.toThrow(/name/i)
  })

  it('rejects folders outside the vault', async () => {
    await expect(setup().vault.create('x', '../..')).rejects.toThrow(/vault/i)
  })

  it('renames an open notebook, carrying identity, recents, pins and unsaved edits', async () => {
    const t = setup()
    const s = await t.vault.create('old')
    const from = join(t.root, 'old.ipynb')
    const to = join(t.root, 'new.ipynb')
    const id = s.store.getDocument().id
    await t.vault.pin(from, true)
    s.store.insertCell(0, 'code', 'unsaved = 1')
    expect(await t.vault.rename(from, 'new')).toBe(to)
    expect(existsSync(from)).toBe(false)
    expect(readFileSync(to, 'utf8')).toContain('unsaved = 1')
    expect(s.store.getDocument()).toMatchObject({ filePath: to, name: 'new.ipynb', id })
    const list = (await t.vault.list()).notebooks
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ pinned: true, open: true, missing: false })
    s.store.updateCellSource(s.store.getDocument().cells[0].id, 'later')
    await s.store.saveFile()
    expect(existsSync(from)).toBe(false)
    expect(t.persistence.resolveNotebookId(to, id)).toBe(id)
  })

  it('renaming a closed notebook with no stored ID keeps its history', async () => {
    const t = setup()
    const p = t.put('a.ipynb')
    const id = t.persistence.resolveNotebookId(p, null)
    const q = await t.vault.rename(p, 'b')
    expect(t.persistence.resolveNotebookId(q, null)).toBe(id)
  })

  it('refuses to rename onto another notebook', async () => {
    const t = setup()
    const a = t.put('a.ipynb')
    t.put('b.ipynb')
    await expect(t.vault.rename(a, 'b')).rejects.toThrow(/already/)
    expect(existsSync(a)).toBe(true)
  })

  it('duplicates next to the original with a fresh identity', async () => {
    const t = setup()
    const s = await t.vault.create('a')
    const p = s.store.getDocument().filePath!
    const c1 = await t.vault.duplicate(p)
    const c2 = await t.vault.duplicate(p)
    expect([c1, c2]).toEqual([join(t.root, 'a copy.ipynb'), join(t.root, 'a copy 2.ipynb')])
    const opened = await t.sessions.openFileInSession(c1)
    expect(opened.store.getDocument().id).not.toBe(s.store.getDocument().id)
  })

  it('moves to trash, but not while open', async () => {
    const t = setup()
    const s = await t.vault.create('a')
    const p = s.store.getDocument().filePath!
    await expect(t.vault.trash(p)).rejects.toThrow(/close/i)
    t.sessions.closeSession(s.sessionId)
    await t.vault.trash(p)
    expect(t.trash).toHaveBeenCalledWith(p)
    expect(await t.names()).toEqual([])
  })

  it('only touches notebooks it listed', async () => {
    const t = setup()
    const outside = join(t.base, 'x.ipynb')
    writeFileSync(outside, '{}')
    writeFileSync(join(t.base, 'passwd'), '')
    mkdirSync(t.root)
    for (const p of [outside, join(t.root, '../x.ipynb'), join(t.base, 'passwd'), join(t.root, 'gone.ipynb')]) {
      await expect(t.vault.trash(p)).rejects.toThrow()
      await expect(t.vault.rename(p, 'y')).rejects.toThrow()
      await expect(t.vault.duplicate(p)).rejects.toThrow()
    }
    expect(t.trash).not.toHaveBeenCalled()
  })
})

describe('drafts', () => {
  it('lists, recovers and discards unsaved work', async () => {
    const t = setup()
    const s = t.sessions.createSession()
    s.store.insertCell(0, 'code', 'precious = 1')
    const id = s.store.getDocument().id
    await t.sessions.flushAll()
    expect((await t.vault.list()).drafts).toEqual([])
    t.sessions.closeSession(s.sessionId)
    expect((await t.vault.list()).drafts).toMatchObject([{ notebookId: id, preview: expect.stringContaining('precious') }])
    const back = t.vault.recover(id)
    expect(back.store.getDocument()).toMatchObject({ id, filePath: null, dirty: true })
    expect(back.store.getDocument().cells[0].source).toBe('precious = 1')
    t.sessions.closeSession(back.sessionId)
    t.vault.discardDraft(id)
    expect((await t.vault.list()).drafts).toEqual([])
  })
})

describe('a vault folder chosen with a trailing slash', () => {
  // KDE's folder picker can answer "/home/me/Notes/"
  it('creates, lists and opens notebooks there', async () => {
    const t = setup()
    mkdirSync(t.root, { recursive: true })
    t.vault.setRoot(t.root + '/')
    await t.vault.create('fresh')
    expect(existsSync(join(t.root, 'fresh.ipynb'))).toBe(true)
    await t.vault.create('inner', 'sub')
    expect(existsSync(join(t.root, 'sub/inner.ipynb'))).toBe(true)
    const listing = await t.vault.list()
    expect(listing.root).toBe(t.root)
    expect(listing.notebooks.every((n) => n.inVault)).toBe(true)
    await t.vault.assertKnown(join(t.root, 'fresh.ipynb'))
  })

  it('reads a slash already saved by an older version', async () => {
    const t = setup()
    mkdirSync(t.root, { recursive: true })
    t.persistence.setPreference('vaultPath', t.root + '/')
    await t.vault.create('fresh')
    expect(t.vault.root()).toBe(t.root)
  })
})
