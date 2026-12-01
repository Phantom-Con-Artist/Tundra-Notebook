import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NbformatV4Schema } from '@shared/schemas/nbformat'
import {
  CreateNotebookEnvArgsSchema,
  InsertCellArgsSchema,
  StartKernelArgsSchema,
  parseOrThrow
} from '@shared/schemas/ipc'
import { PersistenceService } from '../src/main/services/persistence-service'
import { NotebookStore } from '../src/main/notebookStore'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tundra-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Phase 1 — Zod Schemas & IPC Contracts', () => {
  it('validates standard nbformat v4 and preserves unknown metadata', () => {
    const sample = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: { name: 'python3', display_name: 'Python 3' },
        customThirdParty: { keepMe: true }
      },
      cells: [
        {
          id: 'cell-1',
          cell_type: 'code',
          source: ['x = 1\n', 'print(x)'],
          metadata: { tags: ['demo'] },
          execution_count: 1,
          outputs: [{ output_type: 'stream', name: 'stdout', text: '1\n' }]
        }
      ]
    }
    const parsed = NbformatV4Schema.parse(sample)
    expect(parsed.nbformat).toBe(4)
    expect((parsed.metadata as Record<string, unknown>).customThirdParty).toEqual({ keepMe: true })
    expect(parsed.cells).toHaveLength(1)
  })

  it('rejects invalid IPC payloads cleanly', () => {
    expect(() =>
      parseOrThrow(InsertCellArgsSchema, { index: -1, cellType: 'code', source: '' }, 'test')
    ).toThrow(/Invalid IPC payload/)

    expect(() =>
      parseOrThrow(CreateNotebookEnvArgsSchema, { pythonVersion: 'not-a-version' }, 'test')
    ).toThrow(/Invalid IPC payload/)

    const validKernel = parseOrThrow(
      StartKernelArgsSchema,
      { pythonPath: '/usr/bin/python3' },
      'test'
    )
    expect(validKernel.gpuMode).toBe('auto')
  })
})

describe('Phase 1 — SQLite PersistenceService', () => {
  it('stores and retrieves recent notebooks, preferences, sessions, and recovery snapshots', () => {
    const persistence = new PersistenceService(':memory:')
    try {
      persistence.upsertRecentNotebook('/tmp/a.ipynb', 'a.ipynb', '/usr/bin/python3', { cells: 2 })
      persistence.upsertRecentNotebook('/tmp/b.ipynb', 'b.ipynb', null)
      const recents = persistence.listRecentNotebooks(10)
      expect(recents).toHaveLength(2)
      expect(recents.map((r) => r.name)).toContain('a.ipynb')

      persistence.setPreference('autosaveMs', 2000)
      expect(persistence.getPreference('autosaveMs', 5000)).toBe(2000)
      expect(persistence.getPreference('missingKey', 'default')).toBe('default')

      persistence.upsertSession({
        sessionId: 'sess-1',
        filePath: '/tmp/a.ipynb',
        pythonPath: '/usr/bin/python3',
        kernelspecName: 'python3'
      })
      expect(persistence.listSessions()).toHaveLength(1)
      persistence.deleteSession('sess-1')
      expect(persistence.listSessions()).toHaveLength(0)

      persistence.saveRecoverySnapshot('nb-1', null, 'Untitled.ipynb', '{"cells":[]}')
      expect(persistence.listRecoverySnapshots()).toHaveLength(1)
      persistence.clearRecoverySnapshot('nb-1')
      expect(persistence.listRecoverySnapshots()).toHaveLength(0)
    } finally {
      persistence.close()
    }
  })
})

describe('Phase 1 — NotebookStore Atomic Save, Tundra Metadata & Autosave', () => {
  it('saves atomically, preserves nbformat v4 + tundra metadata, and records recent notebook', async () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'demo.ipynb')
    const persistence = new PersistenceService(':memory:')
    const store = new NotebookStore({ persistence, autosaveDelayMs: 0 })

    try {
      const cell = store.insertCell(0, 'code', 'a = 42\nprint(a)', 'user')
      expect(cell.metadata.tundra?.lastEditedBy).toBe('user')
      expect(store.getDocument().dirty).toBe(true)

      await store.saveFile(filePath)
      expect(existsSync(filePath)).toBe(true)
      expect(store.getDocument().dirty).toBe(false)

      const onDisk = JSON.parse(readFileSync(filePath, 'utf-8'))
      expect(onDisk.nbformat).toBe(4)
      expect(onDisk.metadata.tundra.app).toBe('tundra-notebook')
      expect(onDisk.metadata.tundra.schemaVersion).toBe('1.0')

      // Re-open in a fresh store and verify round-trip
      const store2 = new NotebookStore({ persistence, autosaveDelayMs: 0 })
      const loaded = await store2.openFile(filePath)
      expect(loaded.cells[0].source).toBe('a = 42\nprint(a)')
      expect(loaded.metadata.tundra?.app).toBe('tundra-notebook')

      const recents = persistence.listRecentNotebooks()
      expect(recents[0]?.filePath).toBe(filePath)
      store2.dispose()
    } finally {
      store.dispose()
      persistence.close()
    }
  })

  it('debounced autosave writes recovery snapshot for untitled notebooks and saves file-backed notebooks', async () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'auto.ipynb')
    const persistence = new PersistenceService(':memory:')
    const store = new NotebookStore({ persistence, autosaveDelayMs: 50 })

    try {
      // 1. Untitled notebook -> should create SQLite recovery snapshot
      store.insertCell(0, 'code', 'x = 1')
      await new Promise((r) => setTimeout(r, 120))
      expect(persistence.listRecoverySnapshots()).toHaveLength(1)

      // 2. Save to file -> clears snapshot, then edit -> autosaves to disk
      await store.saveFile(filePath)
      expect(persistence.listRecoverySnapshots()).toHaveLength(0)

      const cellId = store.getDocument().cells[0].id
      store.updateCellSource(cellId, 'x = 99')
      expect(store.getDocument().dirty).toBe(true)

      await new Promise((r) => setTimeout(r, 150))
      expect(store.getDocument().dirty).toBe(false)
      const onDisk = JSON.parse(readFileSync(filePath, 'utf-8'))
      expect(onDisk.cells[0].source.join('')).toBe('x = 99')
    } finally {
      store.dispose()
      persistence.close()
    }
  })
})
