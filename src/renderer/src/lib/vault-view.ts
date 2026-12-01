import type { CoreLayer, VaultNotebook } from '@shared/vault'

export type VaultSort = 'modified' | 'opened' | 'name'
/** 'all', 'pinned', 'elsewhere', or `folder:<path>`. */
export type VaultFilter = string

export function filterNotebooks(
  all: VaultNotebook[],
  filter: VaultFilter,
  query: string,
  sort: VaultSort
): VaultNotebook[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = all.filter((n) => {
    if (filter === 'pinned' && !n.pinned) return false
    if (filter === 'elsewhere' && n.inVault) return false
    if (filter.startsWith('folder:')) {
      const folder = filter.slice(7)
      if (!n.inVault || (n.folder !== folder && !n.folder.startsWith(`${folder}/`) && !n.folder.startsWith(`${folder}\\`))) return false
    }
    const haystack = `${n.name} ${n.title} ${n.folder} ${n.preview}`.toLowerCase()
    return words.every((w) => haystack.includes(w))
  })
  const by: Record<VaultSort, (a: VaultNotebook, b: VaultNotebook) => number> = {
    modified: (a, b) => b.modifiedAt - a.modifiedAt,
    opened: (a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })
  }
  return shown.sort((a, b) => Number(b.pinned) - Number(a.pinned) || by[sort](a, b))
}

/** Every folder that holds notebooks, including parents, with counts. */
export function folders(all: VaultNotebook[]): Array<{ path: string; name: string; depth: number; count: number }> {
  const counts = new Map<string, number>()
  for (const n of all) {
    if (!n.inVault || !n.folder) continue
    const parts = n.folder.split(/[\\/]/)
    parts.forEach((_, i) => {
      const p = parts.slice(0, i + 1).join('/')
      counts.set(p, (counts.get(p) ?? 0) + 1)
    })
  }
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([path, count]) => ({ path, count, name: path.split('/').at(-1)!, depth: path.split('/').length - 1 }))
}

export function ago(time: number, now = Date.now()): string {
  const s = Math.max(0, (now - time) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  const day = new Date(time)
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return day.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export interface Say {
  text: string
  tone?: 'error'
}

/** The saved state of a notebook in words. No kernel has checked it, so it never says "current". */
export function saved(n: Pick<VaultNotebook, 'layers' | 'codeCells' | 'textCells' | 'missing' | 'unreadable'> & { pythonOnly?: boolean }): Say[] {
  if (n.missing) return [{ text: 'File not found', tone: 'error' }]
  if (n.unreadable) return [{ text: 'Cannot be read', tone: 'error' }]
  if (n.pythonOnly) return [{ text: 'Python only, not opened here yet' }]
  const count = (l: CoreLayer): number => n.layers.filter((x) => x === l).length
  const [ran, failed, unrun] = [count('ran'), count('error'), count('unrun')]
  if (!ran && !failed && !unrun) return [{ text: 'No code' }]
  if (!ran && !failed) return [{ text: 'Never run' }]
  // Summaries stop at a limit, so say what they cover
  const partial = n.codeCells + n.textCells > n.layers.length ? ` in the first ${n.layers.length} cells` : ''
  if (!failed && !unrun) return [{ text: `All ran${partial}` }]
  const parts: Say[] = []
  if (failed) parts.push({ text: `${failed} failed`, tone: 'error' })
  if (unrun) parts.push({ text: `${unrun} not run` })
  parts.at(-1)!.text += partial
  return parts
}

/** Rows under the headings a person thinks in. Sorting by name has no such headings. */
export function groupRows(shown: VaultNotebook[], sort: VaultSort, now = Date.now()): Array<{ name: string; rows: VaultNotebook[] }> {
  const today = new Date(now).setHours(0, 0, 0, 0)
  const label = (n: VaultNotebook): string => {
    if (n.pinned) return 'Pinned'
    if (sort === 'name') return 'All'
    const t = sort === 'opened' ? (n.lastOpenedAt ? Date.parse(n.lastOpenedAt) : 0) : n.modifiedAt
    if (!t) return sort === 'opened' ? 'Never opened' : 'Earlier'
    const days = Math.round((today - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000)
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'This week' : 'Earlier'
  }
  const groups: Array<{ name: string; rows: VaultNotebook[] }> = []
  for (const n of shown) {
    const name = label(n)
    const group = groups.find((g) => g.name === name)
    if (group) group.rows.push(n)
    else groups.push({ name, rows: [n] })
  }
  return groups
}
