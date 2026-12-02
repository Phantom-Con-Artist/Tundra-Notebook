/** One layer of a notebook's core sample. */
export type CoreLayer = 'text' | 'ran' | 'error' | 'unrun'

export interface VaultNotebook {
  path: string
  name: string
  /** Folder relative to the vault; empty at its root. Absolute for notebooks elsewhere. */
  folder: string
  inVault: boolean
  missing: boolean
  /** A .nb.py without its notebook, as in a fresh clone. Opening it makes the notebook. */
  pythonOnly: boolean
  pinned: boolean
  open: boolean
  modifiedAt: number
  lastOpenedAt: string | null
  title: string
  preview: string
  codeCells: number
  textCells: number
  layers: CoreLayer[]
  pythonVersion: string | null
  /** The file could not be read as a notebook. */
  unreadable: boolean
}

export interface VaultDraft {
  notebookId: string
  name: string
  updatedAt: string
  preview: string
}

export interface VaultListing {
  root: string
  rootExists: boolean
  notebooks: VaultNotebook[]
  drafts: VaultDraft[]
  /** True when the scan stopped at its limit. */
  truncated: boolean
}
