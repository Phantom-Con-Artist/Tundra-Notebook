import { describe, expect, it } from 'vitest'
import { applyPatch, diffDocument } from '@shared/doc-patch'
import type { NotebookDocument } from '@shared/types'
import { NotebookStore } from '../src/main/notebookStore'

describe('document patches', () => {
  it('reproduce every kind of change exactly, sending only what changed', () => {
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    let sent: NotebookDocument | null = null
    let shown: NotebookDocument | null = null
    let biggest = 0
    s.on('change', (doc: NotebookDocument) => {
      const u = structuredClone(diffDocument(sent, doc))
      sent = doc
      if ('full' in u) shown = u.full
      else {
        biggest = Math.max(biggest, u.patch.changed.length)
        shown = applyPatch(shown, u.patch)
      }
      expect(shown).toEqual(doc)
    })
    const ids = Array.from({ length: 30 }, (_, i) => s.insertCell(i, 'code', `x${i}`).id)
    s.updateCellSource(ids[3], 'edited')
    s.appendCellOutput(ids[4], { output_type: 'stream', name: 'stdout', text: 'a' })
    s.appendCellOutput(ids[4], { output_type: 'stream', name: 'stdout', text: 'b' })
    s.moveCell(ids[5], 'up')
    s.deleteCell(ids[6])
    s.updateCellType(ids[7], 'markdown')
    s.setCellRunning(ids[8], true)
    s.recordInstalledPackages(['x'])
    expect(biggest).toBe(1)
  })
  it('refuses a patch that does not follow', () => {
    const s = new NotebookStore({ autosaveDelayMs: 0 })
    s.insertCell(0, 'code', 'a')
    const one = s.getDocument()
    s.insertCell(0, 'code', 'b')
    const two = s.getDocument()
    s.insertCell(0, 'code', 'c')
    const u = diffDocument(two, s.getDocument())
    expect('patch' in u && applyPatch(one, u.patch)).toBeNull()
    expect('patch' in u && applyPatch(null, u.patch)).toBeNull()
  })
  it('a different notebook is always sent whole', () => {
    const a = new NotebookStore({ autosaveDelayMs: 0 })
    const b = new NotebookStore({ autosaveDelayMs: 0 })
    expect('full' in diffDocument(a.getDocument(), b.getDocument())).toBe(true)
  })
})
