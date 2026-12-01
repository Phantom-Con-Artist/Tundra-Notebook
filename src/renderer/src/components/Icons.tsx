import type { ReactNode } from 'react'

const Icon = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true">{children}</svg>
)
export const PlusIcon = () => <Icon><path d="M8 3v10M3 8h10" /></Icon>
export const CrossIcon = () => <Icon><path d="m4 4 8 8m0-8-8 8" /></Icon>
export const DotsIcon = () => <Icon><path d="M3 8h.01M8 8h.01M13 8h.01" strokeWidth="2.4" /></Icon>
export const AgainIcon = () => <Icon><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" /></Icon>
export const Chevron = () => <svg className="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>

export function Mark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="mark">
      <path fill="currentColor" d="M17.694 12A11 11 0 0 1 22.625 9.153A11 11 0 0 0 19.778 4.222A11 11 0 0 1 14.847 7.069A11 11 0 0 0 17.694 12ZM14.847 7.069A11 11 0 0 1 14.847 1.375A11 11 0 0 0 9.153 1.375A11 11 0 0 1 9.153 7.069A11 11 0 0 0 14.847 7.069ZM9.153 7.069A11 11 0 0 1 4.222 4.222A11 11 0 0 0 1.375 9.153A11 11 0 0 1 6.306 12A11 11 0 0 0 9.153 7.069ZM6.306 12A11 11 0 0 1 1.375 14.847A11 11 0 0 0 4.222 19.778A11 11 0 0 1 9.153 16.931A11 11 0 0 0 6.306 12ZM9.153 16.931A11 11 0 0 1 9.153 22.625A11 11 0 0 0 14.847 22.625A11 11 0 0 1 14.847 16.931A11 11 0 0 0 9.153 16.931ZM14.847 16.931A11 11 0 0 1 19.778 19.778A11 11 0 0 0 22.625 14.847A11 11 0 0 1 17.694 12A11 11 0 0 0 14.847 16.931Z" />
    </svg>
  )
}
