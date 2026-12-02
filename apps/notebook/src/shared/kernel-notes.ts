import type { KernelNote } from './discipline'

/** In plain words. `cell` names a cell by its number, or null when it is no longer in the notebook. */
export function sayNote(n: KernelNote, cell: (id: string) => number | null): string {
  const where = (id?: string): string => {
    const at = id ? cell(id) : null
    return at ? `cell ${at}` : 'a cell that was deleted'
  }
  switch (n.why) {
    case 'edited':
      return `${n.name} stays in the kernel from an earlier version of this cell, which made it.`
    case 'self':
      return `${n.name} is now this cell's own result, so the changed code would start from that.`
    case 'other':
      return `${n.name} comes from ${where(n.from)}, not from the nearest cell above that makes it.`
    case 'older':
      return `${n.name} comes from an older version of ${where(n.from)}.`
    case 'held':
      return `Nothing above makes ${n.name}. It works now only because the kernel still holds it, from ${where(n.from)}.`
    case 'nowhere':
      return `Nothing above makes ${n.name}, and the kernel does not hold it.`
    default:
      return `${n.name} was made by ${where(n.from)}.`
  }
}
