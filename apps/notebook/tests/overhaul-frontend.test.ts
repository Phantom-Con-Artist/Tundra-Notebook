// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { worstState } from '@shared/discipline'
import type { VaultNotebook } from '@shared/vault'
import { arcs } from '@renderer/components/Ring'
import { available, command, COMMANDS, findCommands, globalCommand, HINTS, keysLabel, matches, MENUS } from '@renderer/lib/commands'
import { failedLine, message } from '@renderer/lib/failure'
import { commandFor } from '@renderer/lib/keymap'
import { groupRows, saved } from '@renderer/lib/vault-view'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'

const key = (k: string, over = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over })
const ctrl = { ctrlKey: true }

describe('one registry', () => {
  it('every menu item and hint is a command, and every id and global key is unique', () => {
    const ids = MENUS.flatMap((m) => m.items).filter((i) => !['-', 'theme', 'recent'].includes(i))
    for (const id of [...ids, ...Object.values(HINTS).flat()]) expect(() => command(id)).not.toThrow()
    for (const id of Object.values(HINTS).flat()) expect(command(id).keys).toBeTruthy()
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length)
    const keys = COMMANDS.filter((c) => c.global).map((c) => c.keys)
    expect(new Set(keys).size).toBe(keys.length)
  })
  it('the keys shown for page commands are the keys that work', () => {
    const press: Record<string, [string, object?, string?]> = {
      edit: ['Enter'], insertAbove: ['a'], insertBelow: ['b'], cutCell: ['x'], copyCell: ['c'], pasteBelow: ['v'],
      deleteCell: ['d', {}, 'd'], undoDelete: ['z'], moveUp: ['ArrowUp', { altKey: true }], moveDown: ['ArrowDown', { altKey: true }],
      toCode: ['y'], toMarkdown: ['m'], runAdvance: ['Enter', { shiftKey: true }], runStay: ['Enter', ctrl], runInsert: ['Enter', { altKey: true }],
      interrupt: ['i', {}, 'i'], restart: ['0', {}, '0'], nextProblem: ['F8'], shortcuts: ['h'], commands: ['p']
    }
    for (const [id, [k, over, previous]] of Object.entries(press)) {
      expect(commandFor(key(k, over), previous ?? null)).toBe(id)
      expect(COMMANDS.some((c) => c.id === id)).toBe(true)
    }
  })
  it('reads chords exactly', () => {
    expect(globalCommand(key('p', ctrl))?.id).toBe('goto')
    expect(globalCommand(key('P', { ...ctrl, shiftKey: true }))?.id).toBe('commands')
    expect(globalCommand(key('-', ctrl))?.id).toBe('zoomOut')
    expect(globalCommand(key('+', { ...ctrl, shiftKey: true }))?.id).toBe('zoomIn')
    expect(globalCommand(key('Tab', { ...ctrl, shiftKey: true }))?.id).toBe('previousTab')
    expect(globalCommand(key('p'))).toBeUndefined()
    expect(matches('Mod+P', key('p', { metaKey: true }), true)).toBe(true)
    expect(matches('Mod+P', key('p', ctrl), true)).toBe(false)
    expect(keysLabel('Mod+Shift+-')).toMatch(/Shift\+-$/)
  })
  it('offers only what can run here', () => {
    useNotebookStore.setState({ sessions: [] })
    useUiStore.setState({ view: 'home' })
    expect(available(command('runAll'))).toBe(false)
    expect(available(command('new'))).toBe(true)
    expect(findCommands('theme dark').map((c) => c.id)).toEqual(['theme-dark'])
    expect(findCommands('run').some((c) => c.needs === 'notebook')).toBe(false)
  })
})

describe('failures', () => {
  const err = (traceback: string[], evalue = 'x') => ({ output_type: 'error' as const, ename: 'E', evalue, traceback })
  it('finds the line in this cell, not in the function it called', () => {
    const t = ['\u001b[31m---\u001b[39m', '\u001b[36mCell\u001b[39m\u001b[36m \u001b[39mIn[15]\u001b[32m, line 3\u001b[39m\n      1 a', 'Cell In[2], line 9, in f(x)']
    expect(failedLine(err(t))).toBe(3)
    expect(failedLine(err(['  Cell In[4], line 2\n    foo(\n       ^\nSyntaxError']))).toBe(2)
    expect(failedLine(err(['<ipython-input-1> in <module>\n      1 a\n----> 2 b']))).toBe(2)
    expect(failedLine(err([]))).toBeNull()
  })
  it('keeps one line of the message', () => {
    expect(message(err([], 'first\nsecond'))).toBe('first')
    expect(message(err([], ''))).toBe('')
  })
})

describe('rings', () => {
  it('a notebook shows its most urgent state', () => {
    expect(worstState(['fresh', 'stale', 'error'])).toBe('error')
    expect(worstState(['fresh', 'not_run'])).toBe('not_run')
    expect(worstState(['fresh'])).toBe('fresh')
    expect(worstState([])).toBe('not_run')
  })
  it('groups past sixty cells without hiding a problem', () => {
    const many = Array.from({ length: 500 }, (_, i) => (i === 333 ? ('error' as const) : ('fresh' as const)))
    expect(arcs(many)).toHaveLength(60)
    expect(arcs(many)).toContain('error')
  })
})

describe('the vault in words', () => {
  const n = (over: Partial<VaultNotebook>): VaultNotebook => ({
    path: '/v/a', name: 'a', folder: '', inVault: true, missing: false, pinned: false, open: false, modifiedAt: 0, lastOpenedAt: null,
    title: '', preview: '', codeCells: 1, textCells: 0, layers: ['ran'], pythonVersion: null, unreadable: false, ...over
  })
  const say = (over: Partial<VaultNotebook>) => saved(n(over)).map((p) => p.text).join(', ')
  it('says what the file shows and no more', () => {
    expect(say({})).toBe('All ran')
    expect(say({ layers: ['error', 'unrun', 'ran'], codeCells: 3 })).toBe('1 failed, 1 not run')
    expect(say({ layers: ['unrun'] })).toBe('Never run')
    expect(say({ layers: ['text'], codeCells: 0, textCells: 1 })).toBe('No code')
    expect(say({ missing: true })).toBe('File not found')
    expect(say({ layers: ['ran'], codeCells: 200 })).toBe('All ran in the first 1 cells')
  })
  it('groups by the day a person remembers', () => {
    const now = new Date(2026, 10, 30, 15).getTime()
    const at = (d: number) => new Date(2026, 10, d, 9).getTime()
    const rows = [n({ path: 'p', pinned: true }), n({ path: '1', modifiedAt: at(30) }), n({ path: '2', modifiedAt: at(29) }), n({ path: '3', modifiedAt: at(26) }), n({ path: '4', modifiedAt: at(2) })]
    expect(groupRows(rows, 'modified', now).map((g) => g.name)).toEqual(['Pinned', 'Today', 'Yesterday', 'This week', 'Earlier'])
    expect(groupRows(rows, 'name', now).map((g) => g.name)).toEqual(['Pinned', 'All'])
  })
})

beforeEach(() => useUiStore.setState({ view: 'home' }))
