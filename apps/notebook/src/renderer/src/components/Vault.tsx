import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import type { VaultListing, VaultNotebook } from '@shared/vault'
import * as act from '@renderer/lib/actions'
import { tilde } from '@renderer/lib/format'
import { paintPython } from '@renderer/lib/paint'
import { provideVaultActions } from '@renderer/lib/vault-actions'
import { ago, filterNotebooks, folders, groupRows, saved, type VaultSort } from '@renderer/lib/vault-view'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { Chevron, DotsIcon } from './Icons'
import { Item, Line } from './Menus'
import { ResizeHandle } from './ResizeHandle'
import { layerArcs, NotebookRing, Ring } from './Ring'

function useVault() {
  const [listing, setListing] = useState<VaultListing | null>(null)
  const notify = useNotebookStore((s) => s.notify)
  const refresh = useCallback(async () => {
    try {
      setListing(await window.tundra.listVault())
    } catch (err) {
      notify(`The vault could not be read. ${String(err)}`)
    }
  }, [notify])
  useEffect(() => {
    void refresh()
    const again = (): void => void refresh()
    window.addEventListener('focus', again)
    window.addEventListener('tundra-vault', again)
    return () => {
      window.removeEventListener('focus', again)
      window.removeEventListener('tundra-vault', again)
    }
  }, [refresh])
  return { listing, refresh }
}

interface RowActions {
  open: (n: VaultNotebook) => void
  rename: (n: VaultNotebook) => void
  duplicate: (n: VaultNotebook) => void
  pin: (n: VaultNotebook) => void
  reveal: (n: VaultNotebook) => void
  trash: (n: VaultNotebook) => void
  forget: (n: VaultNotebook) => void
}

function Says({ n }: { n: VaultNotebook }) {
  return saved(n).map((p, i) => (
    <span key={p.text}>
      {i > 0 && ', '}
      <span className={p.tone && `say-${p.tone}`}>{p.text}</span>
    </span>
  ))
}

function RowMenu({ n, a }: { n: VaultNotebook; a: RowActions }) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className="icon" aria-label={`Actions for ${n.name}`}><DotsIcon /></Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu" align="end" sideOffset={4} loop>
          {n.missing ? (
            <Item onSelect={() => a.forget(n)}>Remove from list</Item>
          ) : (
            <>
              <Item keys="Enter" onSelect={() => a.open(n)}>Open</Item>
              <Item onSelect={() => a.pin(n)}>{n.pinned ? 'Unpin' : 'Pin'}</Item>
              <Line />
              <Item keys="F2" onSelect={() => a.rename(n)}>Rename</Item>
              {!n.pythonOnly && <Item onSelect={() => a.duplicate(n)}>Duplicate</Item>}
              <Item onSelect={() => a.reveal(n)}>Show in folder</Item>
              <Line />
              {!n.inVault && <Item onSelect={() => a.forget(n)}>Remove from list</Item>}
              <Item keys="Delete" onSelect={() => a.trash(n)}>Move to trash</Item>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

function Preview({ n, a }: { n: VaultNotebook; a: RowActions }) {
  return (
    <aside className="preview" aria-label={`About ${n.name}`}>
      <ResizeHandle name="preview" label="Preview" edge="left" />
      {!n.missing && !n.unreadable && <NotebookRing states={layerArcs(n.layers)} className="focal-ring" />}
      <h2>{n.title || n.name}</h2>
      <p className="preview-path" title={n.path}>{tilde(n.path)}</p>
      <p className="meta">
        <Says n={n} />
        {!n.missing && `. Changed ${ago(n.modifiedAt)}`}
        {n.pythonVersion && `. Python ${n.pythonVersion}`}.
      </p>
      <div className="preview-acts">
        {n.missing ? (
          <button type="button" className="button framed" onClick={() => a.forget(n)}>Remove from list</button>
        ) : (
          <>
            <button type="button" className="button primary" onClick={() => a.open(n)}>Open</button>
            <button type="button" className="button framed" onClick={() => a.rename(n)}>Rename</button>
            {!n.pythonOnly && <button type="button" className="button framed" onClick={() => a.duplicate(n)}>Duplicate</button>}
          </>
        )}
      </div>
      {n.preview && <pre className="code" tabIndex={0} aria-label="Code preview">{paintPython(n.preview).map((p, i) => (p.cls ? <span key={i} className={p.cls}>{p.text}</span> : p.text))}</pre>}
    </aside>
  )
}

function FirstRun({ root, folder }: { root: string; folder: string }) {
  const uv = useNotebookStore((s) => s.uv)
  const clis = useNotebookStore((s) => s.clis)
  return (
    <div className="first-run">
      <NotebookRing states={[]} className="focal-ring" />
      <h2>Notebooks that know whether their output is still true.</h2>
      <p className="meta">Your vault is empty. Notebooks you make are saved in {tilde(root)}.</p>
      <div className="preview-acts">
        <button type="button" className="button primary" onClick={() => void act.newNotebook(folder)}>New notebook</button>
        <button type="button" className="button framed" onClick={act.openNotebook}>Open file</button>
      </div>
      <div className="setup">
        <Ring state={uv.ready ? 'fresh' : uv.stage === 'error' ? 'error' : 'running'} />
        <span>{uv.ready ? 'Python is ready.' : uv.message}</span>
        <Ring state={clis === null ? 'running' : clis.length ? 'fresh' : 'not_run'} />
        <span>
          {clis === null ? 'Looking for agents.' : clis.length ? `Agents found: ${clis.map((c) => c.name).join(', ')}.` : 'No agents found. Notebooks work without them.'}
        </span>
      </div>
    </div>
  )
}

function Drafts({ listing, refresh }: { listing: VaultListing; refresh: () => Promise<void> }) {
  if (!listing.drafts.length) return null
  const discard = async (id: string): Promise<void> => {
    const answer = await useUiStore.getState().ask({
      title: 'Discard this draft?',
      body: 'It was never saved, so it cannot be brought back.',
      actions: [{ label: 'Discard', value: 'yes', danger: true }]
    })
    if (answer !== 'yes') return
    await act.guard(window.tundra.discardDraft(id))
    await refresh()
  }
  return (
    <section>
      <h2 className="group-name">Unsaved drafts</h2>
      <ul className="rows">
        {listing.drafts.map((d) => (
          <li key={d.notebookId} className="row draft">
            <span className="unsaved" aria-hidden="true" />
            <span className="draft-text" title={d.preview}>{d.preview.split('\n')[0] || d.name}</span>
            <span className="row-time">{ago(Date.parse(d.updatedAt))}</span>
            <button type="button" className="button framed" onClick={() => void act.recoverDraft(d.notebookId)}>Recover</button>
            <button type="button" className="button" onClick={() => void discard(d.notebookId)}>Discard</button>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function Vault() {
  const { listing, refresh } = useVault()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<VaultSort>('modified')
  const [filter, setFilter] = useState('all')
  const [selected, setSelected] = useState<string | null>(null)
  const search = useRef<HTMLInputElement | null>(null)
  const list = useRef<HTMLDivElement | null>(null)
  // A folder chosen in the old vault means nothing in a new one
  const [root, setRoot] = useState<string | null>(null)
  if (listing && listing.root !== root) {
    setRoot(listing.root)
    if (root !== null) {
      setFilter('all')
      setSelected(null)
    }
  }

  const all = useMemo(() => listing?.notebooks ?? [], [listing])
  const tree = useMemo(() => folders(all), [all])
  const groups = useMemo(() => groupRows(filterNotebooks(all, filter, query, sort), sort), [all, filter, query, sort])
  const shown = groups.flatMap((g) => g.rows)
  const recent = useMemo(
    () => [...all].filter((n) => !n.missing && !n.unreadable).sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0],
    [all]
  )
  // Where you left off is chosen until you choose something else
  const current = shown.find((n) => n.path === selected) ?? shown.find((n) => n === recent) ?? shown[0] ?? null
  const folder = filter.startsWith('folder:') ? filter.slice(7) : ''
  const name = query.trim()

  const then = async (work: Promise<unknown>): Promise<void> => {
    await act.guard(work)
    await refresh()
  }
  const actions: RowActions = {
    open: (n) => void (n.missing ? undefined : act.openPath(n.path)),
    rename: async (n) => {
      const next = await useUiStore.getState().prompt({ title: `Rename ${n.name}`, label: 'Name', value: n.name, action: 'Rename' })
      if (!next || next === n.name) return
      const path = await act.guard(window.tundra.renameNotebook(n.path, next))
      if (path) setSelected(path)
      await refresh()
    },
    duplicate: async (n) => {
      const path = await act.guard(window.tundra.duplicateNotebook(n.path))
      await refresh()
      if (path) setSelected(path)
    },
    pin: (n) => void then(window.tundra.pinNotebook(n.path, !n.pinned)),
    reveal: (n) => void act.guard(window.tundra.revealNotebook(n.path)),
    forget: (n) => void then(window.tundra.forgetNotebook(n.path)),
    trash: async (n) => {
      const answer = await useUiStore.getState().ask({
        title: `Move ${n.name} to the trash?`,
        body: n.pythonOnly ? 'You can restore it from your system trash.' : 'You can restore it from your system trash. If it is kept in git as Python, that file goes with it.',
        actions: [{ label: 'Move to trash', value: 'yes', danger: true }]
      })
      if (answer === 'yes') await then(window.tundra.trashNotebook(n.path))
    }
  }

  const rowButtons = (): HTMLButtonElement[] => [...(list.current?.querySelectorAll<HTMLButtonElement>('.row-main') ?? [])]
  const focusSelected = (): void => {
    const rows = rowButtons()
    ;(rows.find((r) => r.dataset.path === current?.path) ?? rows[0])?.focus()
  }
  const move = (delta: number): void => {
    const rows = rowButtons()
    const i = rows.findIndex((r) => r === document.activeElement)
    rows[Math.max(0, Math.min(rows.length - 1, i + delta))]?.focus()
  }

  const empty = listing !== null && all.length === 0
  useEffect(() => useUiStore.setState({ vaultEmpty: empty }), [empty])

  useEffect(() =>
    provideVaultActions({
      search: () => search.current?.focus(),
      open: () => current && actions.open(current),
      rename: () => current && !current.missing && void actions.rename(current),
      trash: () => current && !current.missing && void actions.trash(current)
    })
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const ui = useUiStore.getState()
      if (ui.confirm || ui.promptRequest || ui.palette || ui.shortcutsOpen || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      const el = e.target as HTMLElement
      const typing = el.closest?.('input, select, [role="menu"], [role="dialog"]')
      if (typing) return
      if (e.key === '/') {
        e.preventDefault()
        search.current?.focus()
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && el === document.body) {
        e.preventDefault()
        focusSelected()
      } else if (el === document.body && current && !current.missing) {
        if (e.key === 'Enter') actions.open(current)
        else if (e.key === 'F2') void actions.rename(current)
        else if (e.key === 'Delete') void actions.trash(current)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!listing) return <div className="vault" aria-busy="true"><p className="vault-wait" role="status">Opening your vault</p></div>
  const vaultName = listing.root.split(/[\\/]/).filter(Boolean).at(-1) ?? 'Vault'
  const pinned = all.filter((n) => n.pinned).length
  const elsewhere = all.filter((n) => !n.inVault).length
  const place = (value: string, label: string, count: number, depth = 0) => (
    <li key={value}>
      <button type="button" className="place" aria-current={filter === value || undefined} style={{ paddingLeft: 10 + depth * 16 }} onClick={() => setFilter(value)}>
        <span>{label}</span>
        <span className="count">{count}</span>
      </button>
    </li>
  )

  return (
    <div className="vault">
      <nav className="places" aria-label="Vault">
        <ResizeHandle name="places" label="Vault folders" edge="right" />
        <h1>{vaultName}</h1>
        <p className="places-path" title={listing.root}>{tilde(listing.root)}</p>
        <ul>
          {place('all', 'All notebooks', all.length)}
          {pinned > 0 && place('pinned', 'Pinned', pinned)}
          {tree.map((f) => place(`folder:${f.path}`, f.name, f.count, f.depth))}
          {elsewhere > 0 && place('elsewhere', 'Outside this vault', elsewhere)}
        </ul>
        <p className="places-acts">
          <button type="button" className="link" onClick={() => void act.chooseVault()}>Change folder</button>
        </p>
      </nav>

      <main className="shelf">
        {recent && !query && filter === 'all' && (
          <div className="resume">
            <NotebookRing states={layerArcs(recent.layers)} />
            <div className="resume-text">
              <p className="meta">Continue</p>
              <h2>{recent.title || recent.name}</h2>
              <p className="meta">{recent.name}, changed {ago(recent.modifiedAt)}. <Says n={recent} />.</p>
              <button type="button" className="button primary" onClick={() => actions.open(recent)}>Open</button>
            </div>
          </div>
        )}
        {(all.length > 0 || query !== '') && (
          <div className="find">
            <input
              ref={search}
              className="input"
              type="search"
              placeholder="Find by name, heading or code, or name a new notebook"
              aria-label="Find a notebook"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  rowButtons()[0]?.focus()
                } else if (e.key === 'Escape' && query) {
                  e.preventDefault()
                  setQuery('')
                } else if (e.key === 'Enter' && name) {
                  if (shown[0]) actions.open(shown[0])
                  else void act.createNamed(name, folder)
                }
              }}
            />
            <span className="select"><select className="input" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as VaultSort)}>
              <option value="modified">Last changed</option>
              <option value="opened">Last opened</option>
              <option value="name">Name</option>
            </select><Chevron /></span>
            <button type="button" className="button framed" onClick={() => void act.newNotebook(folder)}>New notebook</button>
          </div>
        )}
        {!query && filter === 'all' && <Drafts listing={listing} refresh={refresh} />}
        {listing.truncated && <p className="meta">Showing the first 2,000 notebooks in this folder.</p>}
        {all.length === 0 && !query ? (
          <FirstRun root={listing.root} folder={folder} />
        ) : shown.length === 0 ? (
          <p className="shelf-none">
            {name ? (
              <>No notebook matches "{name}". <button type="button" className="link" onClick={() => void act.createNamed(name, folder)}>Create "{name}"</button></>
            ) : (
              <>Nothing here. <button type="button" className="link" onClick={() => setFilter('all')}>Show all notebooks</button></>
            )}
          </p>
        ) : (
          <div
            ref={list}
            onKeyDown={(e) => {
              if (!(e.target as HTMLElement).classList.contains('row-main')) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                move(e.key === 'ArrowDown' ? 1 : -1)
              } else if (e.key === 'F2' && current && !current.missing) void actions.rename(current)
              else if (e.key === 'Delete' && current && !current.missing) void actions.trash(current)
            }}
          >
            {groups.map((g) => (
              <section key={g.name} className="group" aria-label={g.name}>
                <h2 className="group-name">{g.name}</h2>
                <ul className="rows">
                  {g.rows.map((n) => (
                    <li key={n.path} className="row" data-selected={n === current || undefined} data-missing={n.missing || undefined}>
                      <button
                        type="button"
                        className="row-main"
                        data-path={n.path}
                        onFocus={() => setSelected(n.path)}
                        onClick={(e) => {
                          setSelected(n.path)
                          // Keyboard activation (no pointer detail) opens straight away
                          if (e.detail === 0) actions.open(n)
                        }}
                        onDoubleClick={() => actions.open(n)}
                      >
                        <NotebookRing states={layerArcs(n.layers)} />
                        <span className="row-id">
                          <span className="row-name">{n.name}{n.open && <span className="row-open"> open</span>}</span>
                          <span className="row-title">
                            {[n.title !== n.name && n.title, n.inVault ? n.folder : n.folder.split(/[\\/]/).slice(-2).join('/')].filter(Boolean).join(', ')}
                          </span>
                        </span>
                        <span className="row-say"><Says n={n} /></span>
                        <span className="row-time">{n.missing ? '' : ago(sort === 'opened' && n.lastOpenedAt ? Date.parse(n.lastOpenedAt) : n.modifiedAt)}</span>
                      </button>
                      <RowMenu n={n} a={actions} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </main>
      {current && <Preview n={current} a={actions} />}
    </div>
  )
}
