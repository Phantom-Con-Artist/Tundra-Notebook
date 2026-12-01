import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import type { CompletionResult as KernelResult } from '@shared/types'

/** Jupyter counts code points; editors count UTF-16 units. */
export function toCodePoint(text: string, offset: number): number {
  return Array.from(text.slice(0, offset)).length
}
export function fromCodePoint(text: string, offset: number): number {
  return Array.from(text).slice(0, offset).join('').length
}

export interface KernelCompletionDeps {
  /** A busy kernel cannot answer, so asking would only stall the editor. */
  isIdle: () => boolean
  complete: (code: string, cursor: number) => Promise<KernelResult>
}

export function kernelCompletions(deps: KernelCompletionDeps) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (!context.explicit && !context.matchBefore(/[\w.]+$/)) return null
    if (!deps.isIdle()) return null
    const code = context.state.doc.toString()
    try {
      const r = await deps.complete(code, toCodePoint(code, context.pos))
      if (context.aborted || r.matches.length === 0) return null
      return {
        from: fromCodePoint(code, r.cursorStart),
        options: r.matches.map((label) => ({ label })),
        validFor: /^\w*$/
      }
    } catch {
      return null
    }
  }
}
