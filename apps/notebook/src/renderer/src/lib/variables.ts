import type { KernelView, NameUse } from '@shared/discipline'
import type { KernelVariableInfo } from '@shared/types'

export type Kind = 'data' | 'number' | 'text' | 'collection' | 'function' | 'other'

/** A sign and a word for each kind, so no kind depends on its color. */
export const KINDS: Record<Kind, { sign: string; name: string }> = {
  data: { sign: '▦', name: 'Data' },
  number: { sign: '#', name: 'Numbers' },
  text: { sign: 'T', name: 'Text' },
  collection: { sign: '[]', name: 'Collections' },
  function: { sign: 'ƒ', name: 'Functions' },
  other: { sign: '·', name: 'Other' }
}

export function kindOf(v: Pick<KernelVariableInfo, 'type' | 'shape'>): Kind {
  const t = v.type
  if (/DataFrame|Series|ndarray|Tensor|Array$|Dataset|Index$|csr_|coo_|LazyFrame/.test(t)) return 'data'
  if (/^(int|float|complex|bool|Decimal|Fraction|u?int\d+|float\d+|bool_)$/.test(t)) return 'number'
  if (/^(str|bytes|bytearray|Path|PosixPath|WindowsPath|datetime|date|Timestamp)$/.test(t)) return 'text'
  if (/^(list|tuple|dict|set|frozenset|deque|Counter|defaultdict|OrderedDict|range)$/.test(t)) return 'collection'
  if (/function|method|^type$|^ABCMeta$|partial|lambda/.test(t)) return 'function'
  return 'other'
}

export interface VariableRow extends KernelVariableInfo {
  kind: Kind
  changes: number
  last: number
  writers: string[]
  readers: string[]
  /** In the kernel, though no cell makes it any more. */
  leftOver: boolean
  /** Made here, used by no cell. */
  unused: boolean
  /** The cell whose run made it last, as the kernel itself reported. */
  madeBy?: string
  /** Why it is left over, when the kernel's reports say: its cell was deleted, or no longer makes it. */
  ghost?: 'deleted' | 'edited'
}

export type VariableSort = 'recent' | 'changed' | 'used' | 'kind' | 'name'
export const SORTS: Array<[VariableSort, string]> = [
  ['recent', 'Changed last'],
  ['changed', 'Changed most'],
  ['used', 'Used most'],
  ['kind', 'Kind'],
  ['name', 'Name']
]

export function variableRows(vars: KernelVariableInfo[], names: Record<string, NameUse>, kernel?: KernelView): VariableRow[] {
  // What the kernel reported beats what the code suggests
  const seen = kernel?.watching ? kernel : undefined
  return vars.map((v) => {
    const use = Object.hasOwn(names, v.name) ? names[v.name] : undefined
    const kind = kindOf(v)
    const held = seen && Object.hasOwn(seen.held, v.name) ? seen.held[v.name] : undefined
    const ghost = seen?.ghosts.find((g) => g.name === v.name)?.why
    return {
      ...v,
      kind,
      changes: use?.changes ?? 0,
      last: use?.last ?? 0,
      writers: use?.writers ?? [],
      readers: use?.readers ?? [],
      leftOver: held ? Boolean(ghost) : !use || use.writers.length === 0,
      unused: use !== undefined && use.writers.length > 0 && use.readers.length === 0,
      ...(held ? { madeBy: held.cell } : {}),
      ...(ghost ? { ghost } : {})
    }
  })
}

const KIND_ORDER = Object.keys(KINDS) as Kind[]
export function sortVariables(rows: VariableRow[], sort: VariableSort): VariableRow[] {
  const name = (a: VariableRow, b: VariableRow): number => a.name.localeCompare(b.name, undefined, { numeric: true })
  const by: Record<VariableSort, (a: VariableRow, b: VariableRow) => number> = {
    recent: (a, b) => b.last - a.last,
    changed: (a, b) => b.changes - a.changes,
    used: (a, b) => b.readers.length - a.readers.length,
    kind: (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
    name
  }
  return [...rows].sort((a, b) => by[sort](a, b) || name(a, b))
}
