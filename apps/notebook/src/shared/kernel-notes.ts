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
      return `${n.name} is now this cell's own result, so its next run would start from that.`
    case 'rerun':
      return `This run started from this cell's own earlier result for ${n.name}. Running from the top would not.`
    case 'later':
      return `${n.name} changed in ${where(n.from)} after this cell ran.`
    case 'gone':
      return `${n.name} is made by ${where(n.from)}, but the kernel no longer holds it.`
    case 'compounded':
      return `${n.name} comes from ${where(n.from)}, whose last run started from its own earlier result. Running from the top would give another value.`
    case 'failed':
      return `${n.name} comes from a run of ${where(n.from)} that failed.`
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

const WORD: Record<KernelNote['kind'], string> = { undefined: 'UNDEFINED', old_value: 'OLD VALUE', ghost: 'GHOST' }
const RANK: KernelNote['kind'][] = ['undefined', 'old_value', 'ghost']

/** The note that needs the person most, or null when every note is only said when asked. */
export function topNote(notes: KernelNote[]): KernelNote | null {
  return notes.filter((n) => n.level !== 'info').sort((a, b) => (a.level === b.level ? RANK.indexOf(a.kind) - RANK.indexOf(b.kind) : a.level === 'error' ? -1 : 1))[0] ?? null
}

/** The one word for the margin. */
export function noteWord(notes: KernelNote[]): { word: string; level: KernelNote['level'] } | null {
  const top = topNote(notes)
  return top ? { word: WORD[top.kind], level: top.level } : null
}
