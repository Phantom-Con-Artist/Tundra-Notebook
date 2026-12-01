import { existsSync } from 'fs'
import { join } from 'path'
import { Worker } from 'worker_threads'

interface Result {
  value: string
  diagnostics: Array<{ severity: string; code: string; message: string; line?: number; cellIndex?: number }>
}

export interface Converted {
  text: string
  /** Things worth saying: repaired, left out, unclear. */
  notes: string[]
}

/** The engine's own options that Tundra uses. */
export interface PyOptions {
  embedAttachments?: boolean
  magicPolicy?: 'comment' | 'preserve'
  metadataPolicy?: 'all' | 'none'
}

const TIMEOUT_MS = 30_000

/** The Arctic conversion engine (resources/arctic), off the main thread. Pure text in and out. */
export class Arctic {
  private worker: Worker | null = null
  private next = 1
  private pending = new Map<number, { resolve: (r: Result) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  constructor(private readonly script: string = workerScript()) {}

  async toPy(ipynb: string): Promise<string> {
    // Pasted pictures go along: they are the person's own content, not output
    return (await this.convertToPy(ipynb, { embedAttachments: true })).text
  }

  async fromPy(py: string): Promise<string> {
    return (await this.convertFromPy(py)).text
  }

  async convertToPy(ipynb: string, options: PyOptions = {}): Promise<Converted> {
    return converted(await this.call('ipynbToPy', ipynb, options))
  }

  async convertFromPy(py: string): Promise<Converted> {
    return converted(await this.call('pyToIpynb', py))
  }

  dispose(): void {
    const { worker } = this
    if (worker) this.end(worker, new Error('The converter was stopped.'))
    void worker?.terminate()
  }

  private call(method: string, ...args: unknown[]): Promise<Result> {
    const worker = (this.worker ??= this.start())
    return new Promise((resolve, reject) => {
      const id = this.next++
      const timer = setTimeout(() => {
        this.end(worker, new Error('Converting took too long.'))
        void worker.terminate()
      }, TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      try {
        worker.postMessage({ id, method, args })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  private start(): Worker {
    const worker = new Worker(this.script)
    worker.unref()
    worker.on('message', (m: { id: number; ok: boolean; result: Result; error: string }) => {
      const waiting = this.pending.get(m.id)
      if (!waiting) return
      this.pending.delete(m.id)
      clearTimeout(waiting.timer)
      if (m.ok) waiting.resolve(m.result)
      else waiting.reject(new Error(m.error.replace(/^(Error: )?\[[A-Z0-9_]+\]\s*/, '')))
    })
    worker.on('error', (err) => this.end(worker, err))
    worker.on('exit', () => this.end(worker, new Error('The converter stopped.')))
    return worker
  }

  /** A stopped worker answers nobody; the next call starts another. */
  private end(worker: Worker, err: Error): void {
    if (this.worker !== worker) return
    this.worker = null
    for (const w of this.pending.values()) {
      clearTimeout(w.timer)
      w.reject(err)
    }
    this.pending.clear()
  }
}

const converted = (r: Result): Converted => ({
  text: r.value,
  notes: r.diagnostics.filter((d) => d.severity !== 'info').map((d) => d.message)
})

function workerScript(): string {
  const packaged = join(process.resourcesPath || '', 'arctic', 'worker.cjs')
  return existsSync(packaged) ? packaged : join(process.cwd(), 'resources', 'arctic', 'worker.cjs')
}
