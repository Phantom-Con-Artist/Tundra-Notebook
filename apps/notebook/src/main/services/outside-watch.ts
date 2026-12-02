import { watch, type FSWatcher } from 'fs'
import { basename, dirname } from 'path'
import { copyPath } from './py-copy'

export interface Outside {
  file: string
  kind: string
}

interface Options {
  /** What changed outside Tundra for this notebook, or null when nothing did. */
  check: (sessionId: string) => Promise<Outside | null>
  tell: (sessionId: string, outside: Outside) => void
  /** Git writes a file in several steps; one look after they settle. */
  quiet?: number
}

/**
 * Watches the folders of open notebooks, so a checkout or pull in a terminal is told
 * at once, not only when the Git panel is next opened.
 */
export class OutsideWatch {
  private folders = new Map<string, FSWatcher>()
  private open: Array<{ sessionId: string; filePath: string }> = []
  private timers = new Map<string, NodeJS.Timeout>()
  private said = new Map<string, string>()

  constructor(private readonly o: Options) {}

  follow(open: Array<{ sessionId: string; filePath: string | null }>): void {
    this.open = open.filter((s): s is { sessionId: string; filePath: string } => Boolean(s.filePath))
    const want = new Set(this.open.map((s) => dirname(s.filePath)))
    for (const [folder, w] of this.folders) {
      if (!want.has(folder)) {
        w.close()
        this.folders.delete(folder)
      }
    }
    for (const folder of want) {
      if (this.folders.has(folder)) continue
      try {
        const w = watch(folder, { persistent: false }, (_e, name) => name && this.changed(folder, String(name)))
        w.on('error', () => {
          w.close()
          this.folders.delete(folder)
        })
        this.folders.set(folder, w)
      } catch {
        // A folder that cannot be watched is looked at when the Git panel asks
      }
    }
    const ids = new Set(this.open.map((s) => s.sessionId))
    for (const id of [...this.said.keys()]) if (!ids.has(id)) this.said.delete(id)
  }

  private changed(folder: string, name: string): void {
    for (const s of this.open) {
      if (dirname(s.filePath) !== folder || basename(copyPath(s.filePath)) !== name) continue
      clearTimeout(this.timers.get(s.sessionId))
      this.timers.set(
        s.sessionId,
        setTimeout(() => {
          this.timers.delete(s.sessionId)
          void this.look(s.sessionId)
        }, this.o.quiet ?? 600)
      )
    }
  }

  private async look(sessionId: string): Promise<void> {
    if (!this.open.some((s) => s.sessionId === sessionId)) return
    const now = await this.o.check(sessionId).catch(() => null)
    const key = now ? `${now.file} ${now.kind}` : ''
    if (key === (this.said.get(sessionId) ?? '')) return
    this.said.set(sessionId, key)
    if (now && this.open.some((s) => s.sessionId === sessionId)) this.o.tell(sessionId, now)
  }

  dispose(): void {
    for (const w of this.folders.values()) w.close()
    for (const t of this.timers.values()) clearTimeout(t)
    this.folders.clear()
    this.timers.clear()
  }
}
