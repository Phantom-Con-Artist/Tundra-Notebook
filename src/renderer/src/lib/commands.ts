import { activeSession, isPlaceholder, useNotebookStore } from '@renderer/stores/notebook-store'
import { keepChange, useAgentStore } from '@renderer/stores/agent-store'
import { useUiStore, type SidePanel, type Theme } from '@renderer/stores/ui-store'
import * as act from './actions'
import type { CommandId } from './keymap'
import { vaultActions } from './vault-actions'

export type CommandGroup = 'File' | 'Edit' | 'Run' | 'Kernel' | 'View' | 'Go' | 'Help'

export interface Command {
  id: string
  title: string
  group: CommandGroup
  /** Shown everywhere the command is. "Mod" is Ctrl, or Command on a Mac. */
  keys?: string
  /** Handled for the whole window. Other keys belong to the notebook page or the editor. */
  global?: boolean
  /** Other words people look for. */
  words?: string
  /** One or two words, for the status bar. */
  short?: string
  needs?: 'notebook' | 'vault'
  enabled?: () => boolean
  run: () => void
}

const ui = () => useUiStore.getState()
const MAC = typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac')

const cell = (id: CommandId, title: string, group: CommandGroup, keys: string, more: Partial<Command> = {}): Command => ({
  id,
  title,
  group,
  keys,
  needs: 'notebook',
  run: () => act.runCommand(id),
  ...more
})
const panel = (id: SidePanel, title: string): Command => ({
  id,
  title,
  group: 'View',
  needs: 'notebook',
  words: 'panel dock',
  run: () => ui().toggleSide(id)
})
const theme = (value: Theme, title: string): Command => ({
  id: `theme-${value}`,
  title,
  group: 'View',
  words: 'theme color mode appearance',
  run: () => ui().setTheme(value)
})
const kernelAlive = (): boolean => !['dead', 'disconnected'].includes(activeSession()?.kernelStatus ?? 'disconnected')
const hasStale = (): boolean => act.staleIds().length > 0

/** Every command, once. Menus, the palette, hints and the shortcuts list all read this. */
export const COMMANDS: Command[] = [
  { id: 'new', title: 'New notebook', group: 'File', keys: 'Mod+N', global: true, short: 'new notebook', words: 'create', run: () => void act.newNotebook() },
  { id: 'open', title: 'Open file', group: 'File', keys: 'Mod+O', global: true, short: 'open file', words: 'notebook ipynb', run: act.openNotebook },
  { id: 'save', title: 'Save', group: 'File', keys: 'Mod+S', global: true, needs: 'notebook', run: () => void act.save() },
  { id: 'saveAs', title: 'Save as', group: 'File', needs: 'notebook', run: () => void act.saveAs() },
  { id: 'rename', title: 'Rename notebook', group: 'File', needs: 'notebook', run: () => void act.renameTab() },
  { id: 'exportPy', title: 'Export to Python', group: 'File', keys: 'Mod+Shift+E', global: true, needs: 'notebook', words: 'script py save reproducible', run: () => void act.exportAs('py') },
  { id: 'exportHtml', title: 'Export to HTML', group: 'File', needs: 'notebook', words: 'web page share', run: () => void act.exportAs('html') },
  { id: 'exportPdf', title: 'Export to PDF', group: 'File', needs: 'notebook', words: 'print share', run: () => void act.exportAs('pdf') },
  { id: 'exportMd', title: 'Export to Markdown', group: 'File', needs: 'notebook', words: 'md text share', run: () => void act.exportAs('md') },
  { id: 'exportClean', title: 'Export without outputs', group: 'File', needs: 'notebook', words: 'ipynb clean notebook share', run: () => void act.exportAs('ipynb') },
  { id: 'close', title: 'Close notebook', group: 'File', keys: 'Mod+W', global: true, needs: 'notebook', words: 'tab', run: () => { const s = activeSession(); if (s) void act.closeTab(s.sessionId) } },

  cell('edit', 'Edit cell', 'Edit', 'Enter', { short: 'edit' }),
  cell('insertAbove', 'Insert cell above', 'Edit', 'A', { short: 'above', words: 'add new' }),
  cell('insertBelow', 'Insert cell below', 'Edit', 'B', { short: 'below', words: 'add new' }),
  cell('cutCell', 'Cut cell', 'Edit', 'X'),
  cell('copyCell', 'Copy cell', 'Edit', 'C'),
  cell('pasteBelow', 'Paste cell below', 'Edit', 'V', { enabled: () => ui().clipboard !== null }),
  cell('deleteCell', 'Delete cell', 'Edit', 'D D', { short: 'delete' }),
  cell('undoDelete', 'Undo delete cell', 'Edit', 'Z', { enabled: () => ui().deleted.some((d) => d.notebookId === useNotebookStore.getState().doc?.id) }),
  cell('moveUp', 'Move cell up', 'Edit', 'Alt+ArrowUp'),
  cell('moveDown', 'Move cell down', 'Edit', 'Alt+ArrowDown'),
  cell('toCode', 'Change cell to code', 'Edit', 'Y', { words: 'type python' }),
  cell('toMarkdown', 'Change cell to text', 'Edit', 'M', { words: 'type markdown' }),
  { id: 'split', title: 'Split cell at cursor', group: 'Edit', keys: 'Mod+Shift+-', short: 'split', needs: 'notebook', run: act.splitAtCursor },
  { id: 'revert', title: 'Revert changed line', group: 'Edit', keys: 'Mod+Alt+Z', short: 'revert line', needs: 'notebook', words: 'undo ran restore', run: act.revertLine },
  { id: 'rollback', title: 'Roll back to last good run', group: 'Edit', keys: 'Mod+Alt+B', global: true, needs: 'notebook', words: 'history version restore undo git', run: () => { const id = ui().selectedId; if (id) act.rollback(id) } },
  { id: 'checkpoint', title: 'Save cell checkpoint', group: 'Edit', needs: 'notebook', words: 'history version git commit', run: () => { const id = ui().selectedId; if (id) act.checkpoint(id) } },
  { id: 'clearOutputs', title: 'Clear all outputs', group: 'Edit', needs: 'notebook', run: () => void act.clearOutputs() },
  { id: 'copyOutput', title: 'Copy output of cell', group: 'Edit', needs: 'notebook', words: 'result clipboard', run: () => { const id = ui().selectedId; if (id) act.copyOutput(id) } },

  cell('runAdvance', 'Run and advance', 'Run', 'Shift+Enter', { short: 'run' }),
  cell('runStay', 'Run in place', 'Run', 'Mod+Enter'),
  cell('runInsert', 'Run and insert below', 'Run', 'Alt+Enter'),
  { id: 'runAll', title: 'Run all', group: 'Run', needs: 'notebook', words: 'cells everything', run: act.runAll },
  { id: 'runAbove', title: 'Run all above', group: 'Run', needs: 'notebook', run: act.runAbove },
  { id: 'runBelow', title: 'Run this and below', group: 'Run', needs: 'notebook', run: act.runBelow },
  { id: 'runNeeded', title: 'Run this and what it needs', group: 'Run', keys: 'Mod+Alt+Enter', global: true, needs: 'notebook', words: 'dependencies sequence upstream', run: () => act.runNeeded() },
  { id: 'runRipple', title: 'Run this and what uses it', group: 'Run', needs: 'notebook', words: 'dependents sequence downstream', run: () => act.runRipple() },
  { id: 'runStale', title: 'Run stale cells', group: 'Run', keys: 'Mod+Shift+Enter', global: true, needs: 'notebook', words: 'out of date changed', enabled: hasStale, run: act.runStale },

  cell('interrupt', 'Interrupt', 'Kernel', 'I I', { words: 'stop cancel', enabled: kernelAlive }),
  cell('restart', 'Restart kernel', 'Kernel', '0 0'),
  { id: 'restartAll', title: 'Restart and run all', group: 'Kernel', needs: 'notebook', run: () => void act.restartKernel(true) },
  { id: 'forceStop', title: 'Force stop kernel', group: 'Kernel', needs: 'notebook', words: 'kill', enabled: kernelAlive, run: () => void act.forceStop() },
  { id: 'connectServer', title: 'Run on another machine…', group: 'Kernel', needs: 'notebook', words: 'kaggle remote jupyter server gpu connect', run: () => void act.connectServer() },
  { id: 'newEnv', title: 'New environment for this notebook', group: 'Kernel', needs: 'notebook', words: 'python venv uv', run: () => void act.createEnvironment() },

  panel('outline', 'Outline'),
  panel('variables', 'Variables'),
  panel('packages', 'Packages'),
  { ...panel('flow', 'Flow'), words: 'picture visual graph diagram map dataflow read only' },
  panel('sequence', 'Sequence'),
  panel('history', 'Cell history'),
  panel('git', 'Git'),
  { ...panel('runtime', 'Runtime'), words: 'cpu ram memory gpu vram usage processes' },
  { id: 'dock', title: 'Show or hide the left panel', group: 'View', keys: 'Mod+B', global: true, needs: 'notebook', words: 'dock sidebar', run: act.toggleDock },
  { id: 'agentDiffs', title: 'Show or hide agent changes', group: 'View', keys: 'Mod+Shift+D', global: true, needs: 'notebook', words: 'diff highlight review edits', run: () => useAgentStore.setState((s) => ({ showDiffs: !s.showDiffs })) },
  { id: 'keepAll', title: 'Keep all agent changes', group: 'Edit', needs: 'notebook', words: 'accept diff review', enabled: () => useAgentStore.getState().baselines.size > 0, run: () => keepChange() },
  { id: 'agents', title: 'Agents', group: 'View', keys: 'Ctrl+`', global: true, needs: 'notebook', words: 'ai claude codex terminal panel', run: act.toggleAgents },
  theme('system', 'Match system theme'),
  theme('light', 'Light theme'),
  theme('dark', 'Dark theme'),
  { id: 'zoomIn', title: 'Zoom in', group: 'View', keys: 'Mod+=', global: true, words: 'larger text', run: () => window.tundra.zoom(1) },
  { id: 'zoomOut', title: 'Zoom out', group: 'View', keys: 'Mod+-', global: true, words: 'smaller text', run: () => window.tundra.zoom(-1) },
  { id: 'zoomReset', title: 'Reset zoom', group: 'View', keys: 'Mod+0', global: true, run: () => window.tundra.zoom(0) },

  { id: 'goto', title: 'Go to a cell, notebook or command', group: 'Go', keys: 'Mod+P', global: true, short: 'go to', words: 'search palette find', run: () => act.openPalette('all') },
  { id: 'commands', title: 'Find a command', group: 'Go', keys: 'Mod+Shift+P', global: true, words: 'palette', run: () => act.openPalette('commands') },
  cell('nextProblem', 'Next problem', 'Go', 'F8', { short: 'next problem', words: 'error stale' }),
  { id: 'truth', title: 'What needs you in this notebook', group: 'Go', needs: 'notebook', words: 'errors stale not run state list', run: () => useUiStore.setState({ truthOpen: true }) },
  { id: 'vault', title: 'Vault', group: 'Go', keys: 'Mod+Shift+H', global: true, words: 'home notebooks', run: act.goHome },
  { id: 'nextTab', title: 'Next tab', group: 'Go', keys: 'Ctrl+Tab', global: true, words: 'notebook', run: () => act.cycleTab(1) },
  { id: 'previousTab', title: 'Previous tab', group: 'Go', keys: 'Ctrl+Shift+Tab', global: true, words: 'notebook', run: () => act.cycleTab(-1) },
  { id: 'vaultSearch', title: 'Find a notebook', group: 'Go', keys: '/', short: 'find', needs: 'vault', run: () => vaultActions()?.search() },
  { id: 'vaultOpen', title: 'Open the selected notebook', group: 'Go', keys: 'Enter', short: 'open', needs: 'vault', run: () => vaultActions()?.open() },
  { id: 'vaultRename', title: 'Rename the selected notebook', group: 'File', keys: 'F2', short: 'rename', needs: 'vault', run: () => vaultActions()?.rename() },
  { id: 'vaultTrash', title: 'Move the selected notebook to trash', group: 'File', keys: 'Delete', needs: 'vault', words: 'remove delete', run: () => vaultActions()?.trash() },
  { id: 'changeVault', title: 'Change vault folder', group: 'File', run: () => void act.chooseVault() },

  { id: 'shortcuts', title: 'Keyboard shortcuts', group: 'Help', keys: 'H', words: 'keys help', run: () => useUiStore.setState({ shortcutsOpen: true }) }
]

const byId = new Map(COMMANDS.map((c) => [c.id, c]))
export function command(id: string): Command {
  const found = byId.get(id)
  if (!found) throw new Error(`Unknown command: ${id}`)
  return found
}

/** '-' is a rule; 'recent' and 'theme' are lists the menu builds. */
export const MENUS: Array<{ name: string; items: string[] }> = [
  { name: 'File', items: ['new', 'open', 'recent', '-', 'save', 'saveAs', 'rename', '-', 'exportPy', 'exportHtml', 'exportPdf', 'exportMd', 'exportClean', '-', 'changeVault', 'close'] },
  { name: 'Edit', items: ['cutCell', 'copyCell', 'pasteBelow', '-', 'insertAbove', 'insertBelow', 'deleteCell', 'undoDelete', '-', 'moveUp', 'moveDown', 'toCode', 'toMarkdown', '-', 'split', 'revert', 'rollback', 'checkpoint', 'keepAll', '-', 'copyOutput', 'clearOutputs'] },
  { name: 'Run', items: ['runAdvance', 'runStay', 'runInsert', '-', 'runAll', 'runAbove', 'runBelow', '-', 'runNeeded', 'runRipple', 'runStale'] },
  { name: 'Kernel', items: ['interrupt', 'restart', 'restartAll', '-', 'forceStop', '-', 'newEnv', 'connectServer'] },
  { name: 'View', items: ['outline', 'variables', 'packages', 'flow', 'sequence', 'history', 'git', 'runtime', 'agents', 'agentDiffs', '-', 'theme', '-', 'zoomIn', 'zoomOut', 'zoomReset'] },
  { name: 'Help', items: ['goto', 'commands', 'nextProblem', '-', 'shortcuts'] }
]

export const HINTS = {
  command: ['edit', 'runAdvance', 'insertAbove', 'insertBelow', 'deleteCell', 'nextProblem', 'goto', 'shortcuts'],
  edit: ['runAdvance', 'split', 'revert', 'goto'],
  /** An empty vault has nothing to find or open. */
  empty: ['new', 'open', 'goto'],
  vault: ['vaultSearch', 'vaultOpen', 'vaultRename', 'new', 'open', 'goto']
}

export function where(): 'notebook' | 'vault' {
  return ui().view === 'home' || isPlaceholder(activeSession()) ? 'vault' : 'notebook'
}

/** Can it run right now? */
export function available(c: Command): boolean {
  return (!c.needs || c.needs === where()) && (c.enabled?.() ?? true)
}

const NAMES: Record<string, string> = { Mod: MAC ? '⌘' : 'Ctrl', ArrowUp: '↑', ArrowDown: '↓' }
export function keysLabel(keys: string): string {
  // The last part may itself be "+" or "-", so only split between parts
  return keys.split(/\+(?=.)/).map((k) => NAMES[k] ?? k).join('+')
}

type Key = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

export function matches(keys: string, e: Key, mac = MAC): boolean {
  const parts = keys.split(/\+(?=.)/)
  const key = parts.pop()!
  const ctrl = parts.includes('Ctrl') || (!mac && parts.includes('Mod'))
  const meta = mac && parts.includes('Mod')
  if (e.ctrlKey !== ctrl || e.metaKey !== meta || e.altKey !== parts.includes('Alt')) return false
  // "+" needs Shift on many layouts, and Ctrl with it should still zoom in
  if (key === '=' && (e.key === '+' || e.key === '=')) return true
  return e.shiftKey === parts.includes('Shift') && e.key.toLowerCase() === key.toLowerCase()
}

export function globalCommand(e: Key): Command | undefined {
  return COMMANDS.find((c) => c.global && c.keys && matches(c.keys, e))
}

/** Every word of the query must appear; names that start with it come first. */
export function findCommands(query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const rank = (c: Command): number => {
    const title = c.title.toLowerCase()
    return title.startsWith(words.join(' ')) ? 0 : words.every((w) => title.includes(w)) ? 1 : 2
  }
  return COMMANDS.filter((c) => c.id !== 'goto' && c.id !== 'commands' && available(c))
    .filter((c) => words.every((w) => `${c.title} ${c.group} ${c.words ?? ''}`.toLowerCase().includes(w)))
    .map((c, i) => ({ c, i, r: rank(c) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ c }) => c)
}
