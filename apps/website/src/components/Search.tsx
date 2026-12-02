import { useEffect, useMemo, useRef, useState } from 'react'

interface Entry { title: string; href: string; group: string; text: string; description: string }

/** Finds pages and sections of the documentation, and the questions. */
export default function Search({ base }: { base: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)

  useEffect(() => {
    const open = (): void => {
      if (dialog.current?.open) return
      dialog.current?.showModal()
      document.dispatchEvent(new CustomEvent('tundra:hold', { detail: true }))
      setFailed(false)
      fetch(`${base}search.json`).then((r) => (r.ok ? r.json() : Promise.reject())).then(setEntries, () => setFailed(true))
    }
    const key = (e: KeyboardEvent): void => {
      const typing = (e.target as HTMLElement).closest?.('input, textarea, [contenteditable]')
      if (((e.ctrlKey || e.metaKey) && e.key === 'k') || (e.key === '/' && !typing)) { e.preventDefault(); open() }
    }
    const click = (e: MouseEvent): void => { if ((e.target as Element).closest?.('[data-search]')) open() }
    addEventListener('keydown', key)
    document.addEventListener('click', click)
    return () => { removeEventListener('keydown', key); document.removeEventListener('click', click) }
  }, [base])

  const hits = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!entries) return []
    if (!words.length) return entries.filter((e) => !e.href.includes('#')).slice(0, 7)
    const score = (e: Entry): number => {
      const title = e.title.toLowerCase(), rest = `${e.group} ${e.description} ${e.text}`.toLowerCase()
      let n = 0
      for (const w of words) {
        if (title.startsWith(w)) n += 12
        else if (title.includes(w)) n += 8
        else if (rest.includes(w)) n += 2
        else return 0
      }
      return n + (e.href.includes('#') ? 0 : 1)
    }
    return entries.map((e) => [score(e), e] as const).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]).slice(0, 9).map(([, e]) => e)
  }, [entries, query])

  const close = (): void => dialog.current?.close()
  return (
    <dialog ref={dialog} className="search" aria-label="Search" data-lenis-prevent
      onClose={() => { setQuery(''); setAt(0); document.dispatchEvent(new CustomEvent('tundra:hold', { detail: false })) }}
      onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="search-box">
        <input ref={input} type="search" autoFocus placeholder="Search the documentation" aria-label="Search the documentation" role="combobox" aria-expanded="true" aria-controls="search-hits" aria-activedescendant={hits[at] ? `hit-${at}` : undefined}
          value={query} onChange={(e) => { setQuery(e.target.value); setAt(0) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(hits.length - 1, at + 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, at - 1)) }
            else if (e.key === 'Enter') { e.preventDefault(); document.getElementById(`hit-${at}`)?.click() }
          }} />
        <ul id="search-hits" role="listbox" aria-label="Results">
          {hits.map((h, i) => (
            <li key={h.href} role="presentation">
              <a id={`hit-${i}`} role="option" aria-selected={i === at} href={h.href} onMouseEnter={() => setAt(i)} onClick={close}>
                <b>{h.title}</b><span>{h.group}</span>
              </a>
            </li>
          ))}
        </ul>
        {failed ? <p>The search list could not be loaded. Close this and try again.</p> : entries === null ? <p role="status">Loading</p> : hits.length === 0 && <p role="status">Nothing matches “{query}”. Try another word.</p>}
      </div>
    </dialog>
  )
}
