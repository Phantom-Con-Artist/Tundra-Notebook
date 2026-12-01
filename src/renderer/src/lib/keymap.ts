export type CommandId =
  | 'edit'
  | 'runAdvance'
  | 'runStay'
  | 'runInsert'
  | 'selectNext'
  | 'selectPrevious'
  | 'insertAbove'
  | 'insertBelow'
  | 'toMarkdown'
  | 'toCode'
  | 'cutCell'
  | 'copyCell'
  | 'pasteBelow'
  | 'deleteCell'
  | 'undoDelete'
  | 'moveUp'
  | 'moveDown'
  | 'nextProblem'
  | 'interrupt'
  | 'restart'
  | 'shortcuts'
  | 'commands'

const PLAIN: Record<string, CommandId> = {
  Enter: 'edit',
  ArrowDown: 'selectNext',
  j: 'selectNext',
  ArrowUp: 'selectPrevious',
  k: 'selectPrevious',
  a: 'insertAbove',
  b: 'insertBelow',
  m: 'toMarkdown',
  y: 'toCode',
  x: 'cutCell',
  c: 'copyCell',
  v: 'pasteBelow',
  z: 'undoDelete',
  h: 'shortcuts',
  p: 'commands',
  F8: 'nextProblem'
}
/** Pressed twice, as a guard against accidents. */
const DOUBLE: Record<string, CommandId> = { d: 'deleteCell', i: 'interrupt', '0': 'restart' }

export function isDoubleKey(key: string): boolean {
  return key in DOUBLE
}

type Key = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

/** `previous` is the last key pressed, if recent. */
export function commandFor(e: Key, previous: string | null): CommandId | null {
  const mod = e.ctrlKey || e.metaKey
  if (e.key === 'Enter') {
    if (e.shiftKey && !mod && !e.altKey) return 'runAdvance'
    if (mod && !e.shiftKey && !e.altKey) return 'runStay'
    if (e.altKey && !mod && !e.shiftKey) return 'runInsert'
  }
  if (e.altKey && !mod && !e.shiftKey) {
    if (e.key === 'ArrowUp') return 'moveUp'
    if (e.key === 'ArrowDown') return 'moveDown'
  }
  if (mod || e.altKey || e.shiftKey) return null
  if (isDoubleKey(e.key)) return previous === e.key ? DOUBLE[e.key] : null
  return PLAIN[e.key] ?? null
}
