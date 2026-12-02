import { create } from 'zustand'
import type { CellType } from '@shared/types'

export type SidePanel = 'outline' | 'variables' | 'packages' | 'flow' | 'sequence' | 'history' | 'git' | 'runtime'
export type Theme = 'system' | 'light' | 'dark'

export interface ConfirmRequest {
  title: string
  body: string
  /** plain: a choice among others, not the one to take by default. */
  actions: Array<{ label: string; value: string; danger?: boolean; plain?: boolean }>
  resolve: (value: string | null) => void
}

export interface PromptRequest {
  title: string
  label: string
  value: string
  action: string
  /** What to know first. */
  body?: string
  /** Not shown while typed, and longer than a name. */
  secret?: boolean
  resolve: (value: string | null) => void
}

interface SavedCell {
  type: CellType
  source: string
}

interface UiStore {
  selectedId: string | null
  mode: 'command' | 'edit'
  side: SidePanel | null
  /** The left dock that Ctrl+B brings back. */
  lastSide: SidePanel
  palette: 'all' | 'commands' | null
  cellMenu: { id: string; x: number; y: number } | null
  truthOpen: boolean
  vaultEmpty: boolean
  agentView: 'chat' | 'terminal'
  exportNotes: { path: string; notes: string[]; pins: string[] } | null
  agentsOpen: boolean
  shortcutsOpen: boolean
  theme: Theme
  editingText: Set<string>
  clipboard: SavedCell | null
  deleted: Array<SavedCell & { index: number; notebookId: string }>
  confirm: ConfirmRequest | null
  promptRequest: PromptRequest | null
  view: 'home' | 'notebook'
  /** Drawn for a picture: everything is built, nothing waits to be scrolled to. */
  capture: boolean
  select: (id: string | null, mode?: 'command' | 'edit') => void
  setMode: (mode: 'command' | 'edit') => void
  setEditingText: (id: string, on: boolean) => void
  toggleSide: (side: SidePanel) => void
  setTheme: (theme: Theme) => void
  ask: (request: Omit<ConfirmRequest, 'resolve'>) => Promise<string | null>
  prompt: (request: Omit<PromptRequest, 'resolve'>) => Promise<string | null>
}

export const useUiStore = create<UiStore>((set) => ({
  selectedId: null,
  mode: 'command',
  side: null,
  lastSide: 'variables',
  palette: null,
  cellMenu: null,
  truthOpen: false,
  vaultEmpty: false,
  agentView: 'chat',
  exportNotes: null,
  agentsOpen: false,
  shortcutsOpen: false,
  theme: 'system',
  editingText: new Set(),
  clipboard: null,
  deleted: [],
  confirm: null,
  promptRequest: null,
  view: 'home',
  capture: false,
  select: (selectedId, mode = 'command') => set({ selectedId, mode }),
  setMode: (mode) => set({ mode }),
  setEditingText: (id, on) =>
    set((s) => {
      if (s.editingText.has(id) === on) return s
      const editingText = new Set(s.editingText)
      if (on) editingText.add(id)
      else editingText.delete(id)
      return { editingText }
    }),
  toggleSide: (side) => set((s) => ({ side: s.side === side ? null : side, lastSide: side })),
  setTheme: (theme) => {
    applyTheme(theme)
    set({ theme })
    void window.tundra.setPreference('theme', theme)
  },
  prompt: (request) =>
    new Promise((resolve) => {
      useUiStore.getState().promptRequest?.resolve(null)
      set({
        promptRequest: {
          ...request,
          resolve: (value) => {
            set({ promptRequest: null })
            resolve(value)
          }
        }
      })
    }),
  ask: (request) =>
    new Promise((resolve) => {
      useUiStore.getState().confirm?.resolve(null)
      set({
        confirm: {
          ...request,
          resolve: (value) => {
            set({ confirm: null })
            resolve(value)
          }
        }
      })
    })
}))

export function applyTheme(theme: Theme): void {
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
  window.dispatchEvent(new Event('tundra-theme'))
}
