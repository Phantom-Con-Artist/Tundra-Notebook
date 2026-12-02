import type { KernelNote } from '@shared/discipline'

/** A cell's notes as one short string, so a cell re-renders only when they change. */
export const noteKey = (notes: KernelNote[] | undefined): string => (notes?.length ? JSON.stringify(notes) : '')
export const fromKey = (key: string): KernelNote[] => (key ? (JSON.parse(key) as KernelNote[]) : [])

export { noteWord, sayNote, topNote } from '@shared/kernel-notes'
