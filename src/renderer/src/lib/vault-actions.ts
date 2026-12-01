/** The Vault screen fills this in while it is shown, so commands and hints can reach it. */
export interface VaultActions {
  search: () => void
  open: () => void
  rename: () => void
  trash: () => void
}

let current: VaultActions | null = null

export function provideVaultActions(actions: VaultActions): () => void {
  current = actions
  return () => {
    if (current === actions) current = null
  }
}

export const vaultActions = (): VaultActions | null => current
