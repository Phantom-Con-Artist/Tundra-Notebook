import { kernelName, parseServer } from '@shared/remote'
import type { CellType } from '@shared/types'
import type { CommandId } from './keymap'
import { activeSession, isPlaceholder, refreshEnvs, useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { editorOf, goToLine } from './editors'
import { plain } from './failure'
import { asText } from './mime'
import { notebookHtml } from './export-html'
import { EMPTY, oldInputs, planFor, rippleFrom } from './sequence'
import { revertAtCursor } from './state-marks'

const api = () => window.tundra
const ui = () => useUiStore.getState()
const nb = () => useNotebookStore.getState()
const cells = () => nb().doc?.cells ?? []
const states = () => useDisciplineStore.getState().snapshot?.states ?? {}
const sequence = () => useDisciplineStore.getState().snapshot?.sequence ?? EMPTY
const indexOf = (id: string | null) => cells().findIndex((c) => c.id === id)

export function readable(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/** Give the keyboard back to the notebook after a button or menu. */
export function focusNotebook(): void {
  const { selectedId, mode } = ui()
  const cell = selectedId && document.getElementById(`cell-${selectedId}`)
  if (!cell) return
  if (mode === 'edit') cell.querySelector<HTMLElement>('.cm-content')?.focus()
  else cell.focus({ preventScroll: true })
}

/** Nothing the user starts may fail silently. */
export async function guard<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work
  } catch (err) {
    nb().notify(readable(err))
    return undefined
  }
}

/** These endings are already visible on the cell, or were asked for. */
const EXPECTED = /Kernel restarted|Kernel stopped|Kernel force-killed|Execution aborted/

async function runQuietly(work: Promise<unknown>): Promise<void> {
  try {
    await work
  } catch (err) {
    if (!EXPECTED.test(readable(err))) nb().notify(readable(err))
  }
}

export function runCell(id: string): void {
  const cell = nb().cellsById.get(id)
  if (!cell) return
  if (cell.cell_type === 'code') {
    // The text here may be a keystroke behind; the main process skips empty cells
    void runQuietly(api().runCell(id))
  } else {
    ui().setEditingText(id, false)
  }
}

export function runCells(ids: string[]): void {
  const code = ids.filter((id) => nb().cellsById.get(id)?.cell_type === 'code')
  if (code.length) void runQuietly(api().runCells(code))
}

export function runAll(): void {
  cells().forEach((c) => c.cell_type !== 'code' && ui().setEditingText(c.id, false))
  runCells(cells().map((c) => c.id))
}

export function runAbove(): void {
  runCells(cells().slice(0, Math.max(0, indexOf(ui().selectedId))).map((c) => c.id))
}

export function runBelow(): void {
  const i = indexOf(ui().selectedId)
  if (i >= 0) runCells(cells().slice(i).map((c) => c.id))
}

/** Outputs have no undo, so ask when there is something to lose. */
export async function clearOutputs(): Promise<void> {
  const n = cells().filter((c) => c.outputs.length > 0).length
  if (!n) return nb().inform('There are no outputs to clear.')
  const answer = await ui().ask({
    title: `Clear ${n === 1 ? 'the output of 1 cell' : `the outputs of ${n} cells`}?`,
    body: 'The code stays. Outputs come back only by running it again.',
    actions: [{ label: 'Clear', value: 'yes', danger: true }]
  })
  if (answer === 'yes') await guard(api().clearAllOutputs())
}

/** Plain text of everything a cell printed. */
export function copyOutput(id: string): void {
  const text = (nb().cellsById.get(id)?.outputs ?? [])
    .map((o) => (o.output_type === 'stream' ? asText(o.text) : o.output_type === 'error' ? o.traceback?.join('\n') || `${o.ename}: ${o.evalue}` : asText(o.data?.['text/plain'])))
    .filter(Boolean)
    .join('\n')
  if (text) void copyText(plain(text), 'Output')
  else nb().inform('This cell has no text output.')
}

export const staleIds = (): string[] => {
  const order = cells().map((c) => c.id)
  const old = oldInputs(sequence(), order, states())
  return order.filter((id) => states()[id]?.state === 'stale' || old.has(id))
}

export const runStale = (): void => runCells(staleIds())

export const insertAfter = (id: string | null, type: CellType = 'code'): void =>
  void insertAt(indexOf(id) + 1, type)

export async function insertAt(index: number, type: CellType = 'code', source = ''): Promise<void> {
  const cell = await guard(api().insertCell(index, type, source))
  if (!cell) return
  if (type === 'markdown') ui().setEditingText(cell.id, true)
  ui().select(cell.id, source ? 'command' : 'edit')
}

async function runAdvance(id: string): Promise<void> {
  runCell(id)
  const next = cells()[indexOf(id) + 1]
  if (next) ui().select(next.id, 'command')
  else await insertAt(cells().length)
}

export async function runInsert(id: string): Promise<void> {
  runCell(id)
  await insertAt(indexOf(id) + 1)
}

export async function deleteCell(id: string): Promise<void> {
  const i = indexOf(id)
  const cell = cells()[i]
  if (!cell || !nb().doc) return
  useUiStore.setState((s) => ({
    deleted: [
      ...s.deleted.slice(-19),
      { type: cell.cell_type, source: cell.source, index: i, notebookId: nb().doc!.id }
    ]
  }))
  const neighbor = cells()[i + 1] ?? cells()[i - 1]
  const running = states()[id]?.state === 'running'
  if ((await guard(api().deleteCell(id))) === undefined) return
  ui().select(neighbor?.id ?? null)
  if (cell.source.trim()) nb().inform(running ? `Cell ${i + 1} deleted. It is still running in the kernel.` : `Cell ${i + 1} deleted.`, { label: 'Undo', run: () => void undoDelete() })
}

async function undoDelete(): Promise<void> {
  const last = [...ui().deleted].reverse().find((d) => d.notebookId === nb().doc?.id)
  if (!last) return
  useUiStore.setState((s) => ({ deleted: s.deleted.filter((d) => d !== last) }))
  const cell = await guard(api().insertCell(last.index, last.type, last.source))
  if (cell) ui().select(cell.id)
}

export async function setType(id: string, type: CellType): Promise<void> {
  if (nb().cellsById.get(id)?.cell_type === type) return
  await guard(api().updateCellType(id, type))
  ui().setEditingText(id, type !== 'code')
}

/** `text` comes from the editor, which can be ahead of the store. */
export async function splitCell(id: string, text: string, at: number): Promise<void> {
  const cell = nb().cellsById.get(id)
  if (!cell) return
  const head = text.slice(0, at).replace(/\n$/, '')
  const tail = text.slice(at).replace(/^\n/, '')
  // Without the new cell, shortening this one would lose the rest
  if (!(await guard(api().insertCell(indexOf(id) + 1, cell.cell_type, tail)))) return
  await guard(api().updateCell(id, head))
}

function selectBy(delta: number): void {
  const i = indexOf(ui().selectedId)
  const next = cells()[Math.max(0, Math.min(cells().length - 1, i + delta))]
  if (next) ui().select(next.id)
}

export function nextProblem(): void {
  const old = oldInputs(sequence(), cells().map((c) => c.id), states())
  const start = indexOf(ui().selectedId)
  const n = cells().length
  for (let k = 1; k <= n; k++) {
    const c = cells()[(start + k + n) % n]
    if (['error', 'stale'].includes(states()[c.id]?.state ?? '') || old.has(c.id)) return ui().select(c.id)
  }
}

export async function restartKernel(thenRun = false): Promise<void> {
  const answer = await ui().ask({
    title: thenRun ? 'Restart and run everything?' : 'Restart the kernel?',
    body: 'All variables are cleared. Your code and saved output stay.',
    actions: [{ label: thenRun ? 'Restart and run all' : 'Restart', value: 'yes', danger: true }]
  })
  if (answer !== 'yes') return
  const status = activeSession()?.kernelStatus
  if (status === 'dead' || status === 'disconnected') {
    const path = activeSession()?.pythonPath ?? nb().envs[0]?.pythonPath
    if (!path) return
    if ((await guard(api().startKernel(path).then(() => true))) !== true) return
  } else if ((await guard(api().restartKernel().then(() => true))) !== true) return
  if (thenRun) runAll()
}

export async function forceStop(): Promise<void> {
  const answer = await ui().ask({
    title: 'Force the kernel to stop?',
    body: 'Use this when interrupt does not work. All variables are lost.',
    actions: [{ label: 'Force stop', value: 'yes', danger: true }]
  })
  if (answer === 'yes') await guard(api().forceKillKernel())
}

/** Put the cursor on a line, even if that cell has no editor yet. */
export function showLine(id: string, line: number): void {
  ui().select(id, 'edit')
  goToLine(id, line)
}

export function splitAtCursor(): void {
  const id = ui().selectedId
  const view = editorOf(id)
  if (id && view) void splitCell(id, view.state.doc.toString(), view.state.selection.main.head)
}

export function revertLine(): void {
  const view = editorOf(ui().selectedId)
  if (view && !revertAtCursor(view)) nb().notify('There is no changed line at the cursor.')
}

/** Run what a cell needs, in order, then the cell. */
export function runNeeded(id = ui().selectedId): void {
  if (id) runCells(planFor(sequence(), cells().map((c) => c.id), states(), id))
}
/** Run a cell, then everything that uses it. */
export function runRipple(id = ui().selectedId): void {
  if (id) runCells(rippleFrom(sequence(), cells().map((c) => c.id), id))
}
/** Put a definition before the cell that uses it. */
export async function moveAbove(id: string, before: string): Promise<void> {
  for (let i = indexOf(id); i > indexOf(before) && i > 0; i = indexOf(id)) {
    if ((await guard(api().moveCell(id, 'up'))) !== true) return
    // Wait for the move to come back before deciding on the next one
    for (let tries = 0; indexOf(id) === i && tries < 50; tries++) await new Promise((r) => setTimeout(r, 10))
    if (indexOf(id) === i) return
  }
  ui().select(id)
}
export function rollback(id: string): void {
  void guard(api().rollbackCell(id)).then((done) => done === false && nb().notify('This cell has no earlier run that finished without an error.'))
}
export function checkpoint(id: string): void {
  void guard(api().checkpointCell(id)).then((done) => {
    if (done === undefined) return
    nb().inform(done ? 'Checkpoint saved.' : 'The newest version is already this code.')
    useNotebookStore.setState((s) => ({ runCount: s.runCount + 1 }))
  })
}

export type ExportFormat = 'py' | 'html' | 'pdf' | 'md' | 'ipynb'
export async function exportAs(format: ExportFormat): Promise<void> {
  const doc = nb().doc
  if (!doc) return
  if (format === 'pdf') nb().inform('Writing the PDF.')
  // The settled snapshot, as main uses for the notes: the file and the notes say the same
  const snapshot = format === 'html' || format === 'pdf' ? ((await guard(api().settledDiscipline())) ?? useDisciplineStore.getState().snapshot) : null
  const html = format === 'html' || format === 'pdf' ? await guard(notebookHtml(nb().doc ?? doc, snapshot)) : undefined
  if ((format === 'html' || format === 'pdf') && html === undefined) return
  const done = await guard(api().exportNotebook(format, html))
  if (!done) return
  const name = done.path.split(/[\\/]/).at(-1)
  if (done.notes.length) return useUiStore.setState({ exportNotes: done })
  nb().inform(`Exported ${name}.`, { label: 'Show in folder', run: () => void guard(api().revealExport()) })
}

export const interrupt = (): void => void guard(api().interruptKernel())
export const save = (): Promise<unknown> => guard(api().saveNotebook())
export const saveAs = (): Promise<unknown> => guard(api().saveNotebookAs())
const show = (): void => useUiStore.setState({ view: 'notebook', mode: 'command', truthOpen: false })
export const goHome = (): void => useUiStore.setState({ view: 'home', mode: 'command', truthOpen: false })
export const toggleAgents = (): void => useUiStore.setState((s) => ({ agentsOpen: !s.agentsOpen }))
export const toggleDock = (): void => ui().toggleSide(ui().side ?? ui().lastSide)
export const openPalette = (palette: 'all' | 'commands'): void => useUiStore.setState({ palette, truthOpen: false })

/** Vault, then every open notebook, then round again. */
export function cycleTab(step: 1 | -1): void {
  const open = nb().sessions.filter((s) => !isPlaceholder(s))
  const home = ui().view === 'home' || isPlaceholder(activeSession())
  const at = home ? 0 : open.findIndex((s) => s.isActive) + 1
  const next = (at + step + open.length + 1) % (open.length + 1)
  if (next === 0) goHome()
  else switchTab(open[next - 1].sessionId)
}

export async function copyText(text: string, what: string): Promise<void> {
  if ((await guard(navigator.clipboard.writeText(text).then(() => true))) === true) nb().inform(`${what} copied.`)
}

export async function createNamed(name: string, folder = ''): Promise<void> {
  if (await guard(api().createInVault(name, folder))) show()
}

export async function newNotebook(folder = ''): Promise<void> {
  const name = await ui().prompt({ title: 'New notebook', label: 'Name', value: '', action: 'Create' })
  if (name) await createNamed(name, folder)
}
export const openNotebook = (): void => void guard(api().openNotebookDialog()).then((d) => d && show())
export const openPath = (p: string): void => void guard(api().openNotebookPath(p)).then((d) => d && show())
export const switchTab = (id: string): void => void guard(api().switchSession(id)).then((d) => d && show())
/** Fired after the vault's contents may have changed under the Vault screen. */
const vaultChanged = (): boolean => window.dispatchEvent(new Event('tundra-vault'))
export async function chooseVault(): Promise<void> {
  if (await guard(api().chooseVault())) vaultChanged()
}
export async function recoverDraft(id: string): Promise<void> {
  if ((await guard(api().recoverDraft(id).then(() => true))) === true) show()
}
export async function renameTab(sessionId?: string): Promise<void> {
  const doc = sessionId ? nb().sessions.find((s) => s.sessionId === sessionId) : nb().doc
  if (!doc?.filePath) return void (sessionId ? undefined : save())
  const name = doc.name.replace(/\.ipynb$/, '')
  const next = await ui().prompt({ title: `Rename ${name}`, label: 'Name', value: name, action: 'Rename' })
  if (next && next !== name) await guard(api().renameNotebook(doc.filePath, next))
}

export async function closeTab(sessionId: string): Promise<void> {
  const tab = nb().sessions.find((s) => s.sessionId === sessionId)
  if (!tab) return
  if (tab.dirty) {
    const answer = await ui().ask({
      title: `Save ${tab.name} before closing?`,
      body: tab.joined ? `Its kernel on ${tab.remote} is shared, so it goes on running there.` : 'Closing also stops its kernel.',
      actions: [
        { label: "Don't save", value: 'discard', danger: true },
        { label: 'Save', value: 'save' }
      ]
    })
    if (!answer) return
    if (answer === 'save') {
      if (!tab.isActive) await guard(api().switchSession(sessionId))
      if (!(await save())) return
    }
  }
  if (tab.kernelStatus === 'busy' && !tab.dirty) {
    const answer = await ui().ask({
      title: `${tab.name.replace(/\.ipynb$/, '')} is still running. Close it?`,
      body: tab.joined
        ? `Its kernel on ${tab.remote} is shared, so what runs there goes on, but its output will not reach this notebook.`
        : 'The running cell stops and all variables are lost.',
      actions: [{ label: tab.joined ? 'Close' : 'Stop and close', value: 'yes', danger: !tab.joined }]
    })
    if (answer !== 'yes') return
  }
  const run = useAgentStore.getState().running
  if (run && run.notebookId === tab.notebookId) useAgentStore.getState().cancel()
  await guard(api().closeSession(sessionId))
}

export async function switchEnvironment(pythonPath: string): Promise<void> {
  const at = activeSession()
  if (pythonPath === at?.pythonPath && !at.remote) return
  if (nb().doc?.cells.some((c) => c.execution_count !== null)) {
    const answer = await ui().ask({
      title: 'Switch Python?',
      body: 'The kernel restarts and all variables are cleared.',
      actions: [{ label: 'Switch', value: 'yes', danger: true }]
    })
    if (answer !== 'yes') return
  }
  await guard(api().startKernel(pythonPath))
}

let connecting = false
const NEW_KERNEL = 'new kernel'

export async function connectServer(): Promise<void> {
  // One at a time: a second would race the first for the same kernel
  if (connecting) return nb().notify('Already connecting to a server.')
  connecting = true
  try {
    await connectOnce()
  } finally {
    connecting = false
  }
}

async function connectOnce(): Promise<void> {
  const address = await ui().prompt({
    title: 'Run on another machine',
    body: 'Your code, and any data it loads, go to that machine. For Kaggle: open a notebook there, choose Run, Kaggle Jupyter Server, and copy the VS Code compatible URL. Tundra starts its own kernel there, or joins one that runs, and forgets the address when it closes.',
    label: 'Jupyter server address',
    value: '',
    action: 'Connect',
    secret: true
  })
  if (!address) return
  const parsed = parseServer(address)
  if ('problem' in parsed) return nb().notify(parsed.problem, { label: 'Try again', run: () => void connectServer() })
  // Every step waits, and the person may go to another notebook meanwhile
  const mine = activeSession()?.sessionId
  const moved = (): boolean => activeSession()?.sessionId !== mine
  const gone = (): void => nb().notify('Another notebook was opened meanwhile, so nothing was moved. Connect again from the notebook you want.')
  nb().inform(`Asking ${parsed.label} what runs there.`)
  const found = await guard(api().serverKernels(address))
  if (!found) return
  if (moved()) return gone()
  let join: string | undefined
  let joined = ''
  if (found.kernels.length) {
    const answer = await ui().ask({
      title: `Join a kernel on ${found.label}?`,
      body: 'Joining shares that kernel and its variables with whatever else uses it there, and Tundra leaves it running when it closes. A new kernel starts empty, and Tundra removes it when it closes.',
      actions: [
        ...found.kernels.slice(0, 3).map((k) => ({ label: `Join ${kernelName(k, found.label)}${k.state === 'busy' ? ' (busy)' : ''}`, value: k.id, plain: true })),
        { label: 'Start a new kernel', value: NEW_KERNEL }
      ]
    })
    if (answer === null) return
    if (moved()) return gone()
    const chosen = found.kernels.find((k) => k.id === answer)
    join = chosen?.id
    joined = chosen ? kernelName(chosen, found.label) : ''
  }
  const at = activeSession()
  // Variables here, or on the machine it runs on now, are lost by moving
  if ((at?.kernelPid || at?.remote) && nb().doc?.cells.some((c) => c.execution_count !== null)) {
    const answer = await ui().ask({
      title: `Move to ${parsed.label}?`,
      body: at.joined ? `This notebook stops using the shared kernel on ${at.remote}, which goes on running there.` : `The kernel ${at.remote ? `on ${at.remote}` : 'here'} stops and all variables are cleared.`,
      actions: [{ label: 'Move', value: 'yes', danger: true }]
    })
    if (answer !== 'yes') return
    if (moved()) return gone()
  }
  const name = await guard(api().connectServer(address, join))
  if (name) nb().inform(joined ? `This notebook now runs in ${joined}, on ${name}.` : `This notebook now runs on ${name}.`)
}

export async function createEnvironment(): Promise<void> {
  nb().notify('Creating an environment for this notebook. This can take a minute.')
  const env = await guard(api().createNotebookEnv())
  if (!env) return
  await refreshEnvs()
  await switchEnvironment(env.pythonPath)
}

export function runCommand(command: CommandId): void {
  const id = ui().selectedId
  const i = indexOf(id)
  switch (command) {
    case 'edit':
      if (!id) return
      if (nb().cellsById.get(id)?.cell_type !== 'code') ui().setEditingText(id, true)
      return ui().select(id, 'edit')
    case 'runAdvance':
      return id ? void runAdvance(id) : undefined
    case 'runStay':
      if (id) runCell(id)
      return ui().setMode('command')
    case 'runInsert':
      return id ? void runInsert(id) : undefined
    case 'selectNext':
      return selectBy(1)
    case 'selectPrevious':
      return selectBy(-1)
    case 'insertAbove':
      return void insertAt(Math.max(0, i))
    case 'insertBelow':
      return void insertAt(i + 1)
    case 'toMarkdown':
      return id ? void setType(id, 'markdown') : undefined
    case 'toCode':
      return id ? void setType(id, 'code') : undefined
    case 'copyCell':
    case 'cutCell': {
      const cell = id ? nb().cellsById.get(id) : undefined
      if (!cell) return
      useUiStore.setState({ clipboard: { type: cell.cell_type, source: cell.source } })
      if (command === 'cutCell') void deleteCell(cell.id)
      return
    }
    case 'pasteBelow': {
      const clip = ui().clipboard
      if (clip) void guard(api().insertCell(i + 1, clip.type, clip.source)).then((c) => c && ui().select(c.id))
      return
    }
    case 'deleteCell':
      return id ? void deleteCell(id) : undefined
    case 'undoDelete':
      return void undoDelete()
    case 'moveUp':
    case 'moveDown':
      return id ? void guard(api().moveCell(id, command === 'moveUp' ? 'up' : 'down')) : undefined
    case 'nextProblem':
      return nextProblem()
    case 'interrupt':
      return interrupt()
    case 'restart':
      return void restartKernel()
    case 'shortcuts':
      return useUiStore.setState({ shortcutsOpen: true })
    case 'commands':
      return openPalette('commands')
  }
}
