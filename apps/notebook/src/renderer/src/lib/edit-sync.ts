export interface EditSyncDeps {
  /** Save text to the notebook; resolves with the revision that contains it. base: the text it was typed into. */
  send: (text: string, base?: string) => Promise<{ revision: number }>
  /** The latest known copy of this cell, and the revision it came from. */
  latest: () => { source: string; revision: number } | null
  /** Put text into the editor. */
  apply: (text: string) => void
  /** Text in the editor now. */
  current: () => string
  onError: () => void
}

/**
 * Keeps an editor and the notebook in step. Confirmations and document updates
 * travel on separate channels and can arrive in either order, so a copy is
 * accepted only when it is at least as new as everything typed here.
 */
export function createEditSync(deps: EditSyncDeps) {
  let pending = 0
  let confirmed = 0
  let closed = false
  // The text editor and notebook last agreed on: what was last sent from here, or last taken in.
  // An edit is made to exactly this, so it is the base main compares against (a copy from the store can lag behind)
  let agreed: string | null = null

  function reconcile(): void {
    if (closed || pending > 0) return
    const latest = deps.latest()
    if (!latest || latest.revision < confirmed) return
    if (latest.source !== deps.current()) deps.apply(latest.source)
    agreed = latest.source
  }

  return {
    reconcile,
    async edited(text: string): Promise<void> {
      const base = agreed ?? deps.latest()?.source
      agreed = text
      pending++
      try {
        const { revision } = await deps.send(text, base)
        confirmed = Math.max(confirmed, revision)
      } catch {
        deps.onError()
      } finally {
        pending--
      }
      reconcile()
    },
    close(): void {
      closed = true
    }
  }
}
