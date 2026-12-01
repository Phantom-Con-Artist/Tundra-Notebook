import { useEffect, useMemo, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { VaultNotebook } from '@shared/vault'
import * as act from '@renderer/lib/actions'
import { findCommands, keysLabel, where } from '@renderer/lib/commands'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { layerArcs, NotebookRing, Ring } from './Ring'

interface Found {
  key: string
  group: 'Cells' | 'Notebooks' | 'Commands'
  body: ReactNode
  go: () => void
}

/** The line that matches, or the first one with anything on it. */
function lineFor(source: string, words: string[]): string {
  const lines = source.split('\n').map((l) => l.trim()).filter(Boolean)
  return (words.length && lines.find((l) => words.some((w) => l.toLowerCase().includes(w)))) || lines[0] || ''
}

function useFound(query: string, books: VaultNotebook[]): Found[] {
  const cells = useNotebookStore((s) => s.doc?.cells)
  const snapshot = useDisciplineStore((s) => s.snapshot)
  return useMemo(() => {
    const only = query.startsWith('>')
    const q = query.replace(/^>/, '').trim()
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const hit = (text: string): boolean => {
      const t = text.toLowerCase()
      return words.every((w) => t.includes(w))
    }
    const commands = findCommands(q).map<Found>((c) => ({
      key: c.id,
      group: 'Commands',
      body: (
        <>
          <span className="grow">{c.title} <span className="meta">{c.group}</span></span>
          {c.keys && <kbd>{keysLabel(c.keys)}</kbd>}
        </>
      ),
      go: c.run
    }))
    if (only) return commands
    const inCells = (where() === 'notebook' ? cells ?? [] : [])
      .filter((c) => c.source.trim() && (words.length ? hit(c.source) : c.cell_type === 'code'))
      .slice(0, 30)
      .map<Found>((c) => {
        const code = c.cell_type === 'code'
        const line = lineFor(c.source, words)
        return {
          key: c.id,
          group: 'Cells',
          body: (
            <>
              {code ? <Ring state={snapshot?.states[c.id]?.state ?? 'not_run'} /> : <span className="palette-blank" />}
              {code ? <code className="grow mono">{line}</code> : <span className="grow">{line.replace(/^#+\s*/, '')}</span>}
              <span className="meta">{!code ? 'text' : c.execution_count ? `run ${c.execution_count}` : 'not run'}</span>
            </>
          ),
          go: () => useUiStore.getState().select(c.id)
        }
      })
    const inBooks = books
      .filter((n) => !n.missing && hit(`${n.name} ${n.title} ${n.folder}`))
      .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))
      .slice(0, 20)
      .map<Found>((n) => ({
        key: n.path,
        group: 'Notebooks',
        body: (
          <>
            <NotebookRing states={layerArcs(n.layers)} />
            <span className="grow">{n.name} {n.title && n.title !== n.name && <span className="meta">{n.title}</span>}</span>
            <span className="meta">{n.open ? 'open' : n.inVault ? n.folder || 'vault' : 'outside the vault'}</span>
          </>
        ),
        go: () => act.openPath(n.path)
      }))
    if (!q) {
      return where() === 'notebook'
        ? [...inCells.slice(0, 6), ...inBooks.slice(0, 4), ...commands.slice(0, 8)]
        : [...inBooks.slice(0, 8), ...commands.slice(0, 8)]
    }
    const found = [...commands, ...inCells, ...inBooks]
    if (found.length) return found
    return [{ key: 'create', group: 'Notebooks', body: <span className="grow">Create "{q}"</span>, go: () => void act.createNamed(q) }]
  }, [query, books, cells, snapshot])
}

function Body({ start, done }: { start: string; done: (go: () => void) => void }) {
  const [query, setQuery] = useState(start)
  const [at, setAt] = useState(0)
  const [books, setBooks] = useState<VaultNotebook[]>([])
  const found = useFound(query, books)
  useEffect(() => {
    void window.tundra.listVault().then((l) => setBooks(l.notebooks)).catch(() => {})
  }, [])
  const chosen = Math.min(at, found.length - 1)
  useEffect(() => {
    document.getElementById(`found-${chosen}`)?.scrollIntoView({ block: 'nearest' })
  }, [chosen, found])
  return (
    <>
      <input
        className="palette-input"
        role="combobox"
        aria-expanded="true"
        aria-controls="found"
        aria-autocomplete="list"
        aria-activedescendant={found.length ? `found-${chosen}` : undefined}
        aria-label="Go to a cell, notebook or command"
        placeholder="Go to a cell, notebook or command"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => { setQuery(e.target.value); setAt(0) }}
        onKeyDown={(e) => {
          const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key]
          if (step) {
            e.preventDefault()
            setAt(Math.max(0, Math.min(found.length - 1, chosen + step)))
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (found[chosen]) done(found[chosen].go)
          }
        }}
      />
      <div className="palette-list" id="found" role="listbox" aria-label="Results">
        {found.length === 0 && <p className="palette-none">No command matches. Try another word.</p>}
        {found.map((f, i) => (
          <div key={f.group + f.key} role="presentation">
            {f.group !== found[i - 1]?.group && <div className="menu-group" role="presentation">{f.group}</div>}
            <div
              id={`found-${i}`}
              className="palette-item"
              role="option"
              aria-selected={i === chosen}
              onMouseMove={() => setAt(i)}
              onClick={() => done(f.go)}
            >
              {f.body}
            </div>
          </div>
        ))}
      </div>
      <p className="palette-foot">
        <span><kbd>Enter</kbd> open</span>
        <span><kbd>&gt;</kbd> commands only</span>
        <span><kbd>Esc</kbd> close</span>
      </p>
    </>
  )
}

export function Palette() {
  const mode = useUiStore((s) => s.palette)
  const close = (): void => useUiStore.setState({ palette: null })
  return (
    <Dialog.Root open={mode !== null} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content
          className="palette"
          // The caret goes after ">", so typing adds to it
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            const input = (e.currentTarget as HTMLElement).querySelector('input')
            input?.focus()
            input?.setSelectionRange(input.value.length, input.value.length)
          }}
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            const ui = useUiStore.getState()
            if (where() === 'notebook' && !ui.confirm && !ui.promptRequest && !ui.shortcutsOpen && !ui.truthOpen) act.focusNotebook()
          }}
        >
          <Dialog.Title className="sr">Go to</Dialog.Title>
          {/* Close first: what runs next may open a dialog of its own */}
          <Body
            key={mode}
            start={mode === 'commands' ? '>' : ''}
            done={(go) => {
              close()
              setTimeout(go)
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
