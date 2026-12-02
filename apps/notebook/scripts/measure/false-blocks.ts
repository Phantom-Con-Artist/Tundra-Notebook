// Stage 2, task 6: in notebooks that run top to bottom, every finding Tundra is certain of
// would be a false block in stage 3. Run: npx tsx scripts/measure/false-blocks.ts <folder>...
import { execFileSync } from 'child_process'
import { readdirSync, statSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { kernelView } from '../../src/main/services/kernel-tree'
import type { TreeCell } from '../../src/main/services/notebook-tree'

const files = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n)
  if (n.startsWith('.')) return []
  return statSync(p).isDirectory() ? files(p) : n.endsWith('.ipynb') ? [p] : []
})
const paths = process.argv.slice(2).flatMap(files)
const python = join(homedir(), '.tundra-notebook/bridge-env/bin/python')
const all = JSON.parse(execFileSync(python, ['scripts/measure/cell-names.py', ...paths], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })) as Record<string, Array<{ id: string; names: TreeCell['names'] }>>

let notebooks = 0, cellsSeen = 0, unreadable = 0
const certain: Array<{ file: string; cell: string; name: string }> = []
const warnings: Record<string, number> = {}
for (const [file, list] of Object.entries(all)) {
  notebooks++
  cellsSeen += list.length
  unreadable += list.filter((c) => !c.names).length
  // A run from the top, looked at the moment each cell runs: what the kernel holds then
  const cells: TreeCell[] = list.map((c) => ({ id: c.id, names: c.names, run: null }))
  const held = new Map<string, { cell: string; order: number }>()
  list.forEach((c, i) => {
    const states = Object.fromEntries(list.map((x, j) => [x.id, j < i ? ('fresh' as const) : ('not_run' as const)]))
    const v = kernelView(cells.slice(0, i + 1), states, held, true)
    for (const n of v.notes[c.id] ?? []) {
      if (n.level === 'error') certain.push({ file: file.replace(homedir(), '~'), cell: c.id, name: n.name })
      else warnings[`${n.kind}/${n.why}/${n.level}`] = (warnings[`${n.kind}/${n.why}/${n.level}`] ?? 0) + 1
    }
    for (const n of [...(c.names?.writes ?? []), ...(c.names?.maybeWrites ?? []), ...(c.names?.imports ?? [])]) held.set(n, { cell: c.id, order: i + 1 })
  })
}
const byName: Record<string, number> = {}
for (const c of certain) byName[c.name] = (byName[c.name] ?? 0) + 1
console.log(JSON.stringify({ notebooks, cells: cellsSeen, unreadable, certain: certain.length, notebooksWithCertain: new Set(certain.map((c) => c.file)).size, warnings, topNames: Object.entries(byName).sort((a, b) => b[1] - a[1]).slice(0, 25), examples: certain.slice(0, 40) }, null, 1))
