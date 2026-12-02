import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import type { CellRole } from '@shared/discipline'
import { hashText } from './run-ledger'
import type { Statement } from './statement-diff'

export interface CodeFacts {
  semanticHash: string
  statements: Statement[]
}

/** Names a cell takes from other cells and leaves for them. "Maybe" is inside a branch, loop or function. */
export interface NameFacts {
  reads: string[]
  maybeReads: string[]
  writes: string[]
  maybeWrites: string[]
  mutations: string[]
  /** Names used that Python or the kernel provides when no cell does. */
  builtins: string[]
  opaque: string[]
  /** Names `del` removes for certain, and does not make again. */
  deletes?: string[]
  /** Names bound together to one drawing: fig, ax = plt.subplots(). */
  figures?: string[][]
  /** Names whose methods are called; a change only when the name is a drawing. */
  draws?: string[]
  /** Rebound by building on the last value: x += 1, x = x + 1. Run again, such a cell compounds. */
  accumulates?: string[]
  /** For each top-level function or class, the globals it reads when called. */
  functions?: Record<string, string[]>
  /** Read inside a function body, so when it is called. */
  deferred?: string[]
  modules?: string[]
  /** Names that are only ever an import here. */
  imports?: string[]
  role?: CellRole
}

interface Answer {
  facts: CodeFacts | null
  names: NameFacts | null
  syntax?: { line: number; message: string } | null
}

interface Worker {
  proc: ChildProcessWithoutNullStreams
  pending: Map<number, (answer: Answer, answered: boolean) => void>
}

const NOTHING: Answer = { facts: null, names: null }

export interface CodeAnalyzerOptions {
  scriptPath?: string
  timeoutMs?: number
}

const CACHE_SIZE = 1000
const RETRY_AFTER_MS = 10_000

/** Used when code cannot be parsed: every non-blank line is its own statement. */
export function fallbackFacts(source: string): CodeFacts {
  const statements = source
    .split(/\r\n|\r|\n/)
    .map((text, i) => ({
      hash: hashText(text),
      line: i + 1,
      endLine: i + 1,
      source: text,
      wholeLines: true
    }))
    .filter((s) => s.source.trim() !== '')
  return { semanticHash: hashText(source), statements }
}

/** Parses cell source in a small helper process per Python. Never runs it. */
export class CodeAnalyzer {
  private workers = new Map<string, Worker>()
  private cache = new Map<string, Answer>()
  private asking = new Map<string, Promise<Answer>>()
  private downUntil = new Map<string, number>()
  private nextId = 1
  private readonly timeoutMs: number

  constructor(private readonly options: CodeAnalyzerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 3000
  }

  available(pythonPath: string): boolean {
    return (this.downUntil.get(pythonPath) ?? 0) <= Date.now()
  }

  /** Null when the code cannot be parsed or the analyzer is unavailable. */
  async analyze(pythonPath: string, source: string): Promise<CodeFacts | null> {
    return (await this.answer(pythonPath, source)).facts
  }

  /** Null for cells that are not Python, or when the analyzer is unavailable. */
  async names(pythonPath: string, source: string): Promise<NameFacts | null> {
    return (await this.answer(pythonPath, source)).names
  }

  /** The names already known for this code, without waiting; undefined when not asked yet. */
  cachedNames(pythonPath: string, source: string): NameFacts | null | undefined {
    return this.cache.get(`${pythonPath}\0${source}`)?.names
  }

  /** Where the code stops being Python; null when it parses or is not meant to be Python. */
  async syntax(pythonPath: string, source: string): Promise<{ line: number; message: string } | null> {
    return (await this.answer(pythonPath, source)).syntax ?? null
  }

  private async answer(pythonPath: string, source: string): Promise<Answer> {
    const key = `${pythonPath}\0${source}`
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached
    if (!this.available(pythonPath)) return NOTHING
    const pending = this.asking.get(key)
    if (pending) return pending
    const asked = this.askAndKeep(pythonPath, source, key).finally(() => this.asking.delete(key))
    this.asking.set(key, asked)
    return asked
  }

  private async askAndKeep(pythonPath: string, source: string, key: string): Promise<Answer> {
    const { answer, answered } = await this.ask(pythonPath, source)
    if (answered) {
      this.cache.set(key, answer)
      if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!)
    } else {
      this.downUntil.set(pythonPath, Date.now() + RETRY_AFTER_MS)
      this.kill(pythonPath)
    }
    return answer
  }

  killAll(): void {
    for (const pythonPath of [...this.workers.keys()]) this.kill(pythonPath)
  }

  dispose(): void {
    this.killAll()
    this.cache.clear()
  }

  private ask(
    pythonPath: string,
    source: string
  ): Promise<{ answer: Answer; answered: boolean }> {
    return new Promise((resolve) => {
      const worker = this.worker(pythonPath)
      const id = this.nextId++
      const timer = setTimeout(() => worker.pending.get(id)?.(NOTHING, false), this.timeoutMs)
      worker.pending.set(id, (answer, answered) => {
        clearTimeout(timer)
        worker.pending.delete(id)
        resolve({ answer, answered })
      })
      worker.proc.stdin.write(JSON.stringify({ id, source }) + '\n')
    })
  }

  private worker(pythonPath: string): Worker {
    const existing = this.workers.get(pythonPath)
    if (existing) return existing

    // -I: ignore the user's working directory, environment and site customizations
    const proc = spawn(pythonPath, ['-I', '-u', this.scriptPath()], {
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const worker: Worker = { proc, pending: new Map() }
    this.workers.set(pythonPath, worker)

    const fail = (): void => {
      if (this.workers.get(pythonPath) === worker) this.workers.delete(pythonPath)
      for (const done of [...worker.pending.values()]) done(NOTHING, false)
    }
    proc.on('error', fail)
    proc.on('exit', fail)
    proc.stdin.on('error', () => {})
    proc.stderr.resume()

    let buffer = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        try {
          const msg = JSON.parse(line) as { id: number } & Answer
          worker.pending.get(msg.id)?.({ facts: msg.facts, names: msg.names ?? null, syntax: msg.syntax ?? null }, true)
        } catch {
          // not a protocol line
        }
      }
    })
    return worker
  }

  private kill(pythonPath: string): void {
    const worker = this.workers.get(pythonPath)
    if (!worker) return
    this.workers.delete(pythonPath)
    for (const done of [...worker.pending.values()]) done(NOTHING, false)
    worker.proc.kill('SIGKILL')
  }

  scriptPath(): string {
    if (this.options.scriptPath) return this.options.scriptPath
    const prodPath = join(process.resourcesPath || '', 'python', 'analyzer.py')
    if (existsSync(prodPath)) return prodPath
    return join(process.cwd(), 'resources', 'python', 'analyzer.py')
  }
}
