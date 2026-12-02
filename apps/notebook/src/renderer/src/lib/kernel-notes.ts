import type { KernelNote } from '@shared/discipline'

const WORD: Record<KernelNote['kind'], string> = { undefined: 'UNDEFINED', old_value: 'OLD VALUE', ghost: 'GHOST' }
const RANK: KernelNote['kind'][] = ['undefined', 'old_value', 'ghost']

/** A cell's notes as one short string, so a cell re-renders only when they change. */
export const noteKey = (notes: KernelNote[] | undefined): string => (notes?.length ? JSON.stringify(notes) : '')
export const fromKey = (key: string): KernelNote[] => (key ? (JSON.parse(key) as KernelNote[]) : [])

/** The one word for the margin: the note that needs the person most. */
export function noteWord(notes: KernelNote[]): { word: string; level: KernelNote['level'] } | null {
  const top = notes.filter((n) => n.level !== 'info').sort((a, b) => (a.level === b.level ? RANK.indexOf(a.kind) - RANK.indexOf(b.kind) : a.level === 'error' ? -1 : 1))[0]
  return top ? { word: WORD[top.kind], level: top.level } : null
}

export { sayNote } from '@shared/kernel-notes'
