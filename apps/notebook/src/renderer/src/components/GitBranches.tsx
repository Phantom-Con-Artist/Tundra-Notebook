import { useState } from 'react'
import type { CellConflict, GitBranch, MergeChoice, MergeChoices, MergePreview, RemoteFacts, SetAside } from '@shared/history'
import * as act from '@renderer/lib/actions'
import { ago } from '@renderer/lib/vault-view'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { Diff } from './Diff'

/** The cells two versions do not agree on. `here` and `there` name them. */
function Choose({ cells, open = true, here, there, chosen, choose }: { cells: CellConflict[]; /** It is the notebook on screen, so its cells have numbers. */ open?: boolean; here: string; there: string; chosen: MergeChoices; choose: (id: string, c: MergeChoice) => void }) {
  const doc = useNotebookStore((s) => s.doc?.cells)
  return (
    <ul className="conflicts">
      {cells.map((c, i) => {
        const now = chosen[c.cellId]
        const number = open ? (doc?.findIndex((x) => x.id === c.cellId) ?? -1) + 1 : 0
        const title = number ? `cell ${number}` : open ? `a cell that is not in ${here}` : 'a cell of another notebook'
        const pick = (p: 'ours' | 'theirs' | 'both', label: string) => (
          <button type="button" className="button framed" aria-pressed={now?.pick === p} onClick={() => choose(c.cellId, { pick: p })}>{label}</button>
        )
        return (
          <li key={c.cellId} data-chosen={now ? '' : undefined}>
            <fieldset>
              <legend>
                {i + 1} of {cells.length}, {title}
              </legend>
              <p className="meta">
                {c.why === 'both' ? `Both changed it. Lines marked + are from ${there}.` : c.why === 'deletedHere' ? `Deleted in ${here}, changed in ${there}.` : `Changed in ${here}, deleted in ${there}.`}
              </p>
              {c.why === 'both' ? <Diff before={c.ours} after={c.theirs} /> : <Diff before={c.base} after={c.ours || c.theirs} />}
              <div className="dock-acts choices">
                {c.why === 'both' ? (
                  <>
                    {pick('ours', here)}
                    {pick('theirs', there)}
                    {pick('both', 'Both')}
                    <button type="button" className="button framed" aria-pressed={now?.pick === 'text'} onClick={() => now?.pick !== 'text' && choose(c.cellId, { pick: 'text', text: now?.pick === 'theirs' ? c.theirs : now?.pick === 'both' ? `${c.ours}\n\n${c.theirs}` : c.ours })}>Edit</button>
                  </>
                ) : (
                  <>
                    {pick(c.why === 'deletedHere' ? 'theirs' : 'ours', 'Keep the cell')}
                    {pick(c.why === 'deletedHere' ? 'ours' : 'theirs', 'Delete it')}
                  </>
                )}
              </div>
              {now?.pick === 'text' && (
                <textarea className="input code-input" aria-label={`Text of ${title}`} rows={Math.min(14, now.text.split('\n').length + 1)} spellCheck={false} value={now.text} onChange={(e) => choose(c.cellId, { pick: 'text', text: e.target.value })} />
              )}
            </fieldset>
          </li>
        )
      })}
    </ul>
  )
}

export interface MergeState {
  name: string
  preview: MergePreview
}

/** What a merge would do, and the cells to choose between. Nothing happens until Merge. */
export function MergeReview({ state, into, own, done }: { state: MergeState; into: string; /** Where the open notebook is in the repository. */ own: string; done: () => Promise<void> }) {
  const [choices, setChoices] = useState<Record<string, MergeChoices>>({})
  const [busy, setBusy] = useState(false)
  const { name, preview } = state
  const left = preview.conflicts.reduce((n, f) => n + f.cells.filter((c) => !choices[f.file]?.[c.cellId]).length, 0)
  const merge = async (): Promise<void> => {
    setBusy(true)
    const ok = await act.guard(window.tundra.gitMerge(name, choices, preview.head, preview.other).then(() => true))
    setBusy(false)
    if (!ok) return
    useNotebookStore.getState().inform(`Merged ${name} into ${into}.`)
    await done()
  }
  return (
    <section aria-label={`Merge ${name}`}>
      <p className="dock-lead">
        Merge <b>{name}</b> into <b>{into}</b>
      </p>
      <p className="meta dock-lead">
        {preview.commits} {preview.commits === 1 ? 'commit' : 'commits'}, {preview.files.length} {preview.files.length === 1 ? 'file' : 'files'}: {preview.files.slice(0, 4).join(', ')}{preview.files.length > 4 ? ' and more' : ''}
      </p>
      {preview.others.length > 0 && <p className="dock-lead say-stale">{preview.others.slice(0, 4).join(', ')} changed on both sides and is not a notebook. Merge in a terminal.</p>}
      {preview.conflicts.map((f) => (
        <div key={f.file}>
          <h3 className="group-name">{f.file}</h3>
          <Choose cells={f.cells} open={f.file === own} here={into} there={name} chosen={choices[f.file] ?? {}} choose={(id, c) => setChoices((all) => ({ ...all, [f.file]: { ...all[f.file], [id]: c } }))} />
        </div>
      ))}
      <div className="dock-acts">
        <button type="button" className="button primary" disabled={busy || left > 0 || preview.others.length > 0} onClick={() => void merge()}>
          {left ? `${left} ${left === 1 ? 'cell' : 'cells'} to choose` : 'Merge'}
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => void done()}>Cancel</button>
      </div>
    </section>
  )
}

/** Branches of the repository, opened from the branch name. */
export function Branches({ branches, current, refresh, review }: { branches: GitBranch[]; current: string; refresh: () => Promise<void>; review: (m: MergeState) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (work: Promise<unknown>, said: string): Promise<boolean> => {
    setBusy(true)
    const ok = await act.guard(work.then(() => true))
    setBusy(false)
    if (ok) useNotebookStore.getState().inform(said)
    await refresh()
    return Boolean(ok)
  }
  const merge = async (b: GitBranch): Promise<void> => {
    setBusy(true)
    const preview = await act.guard(window.tundra.gitMergePreview(b.name, {}))
    setBusy(false)
    if (!preview) return
    if (preview.kind === 'nothing') useNotebookStore.getState().inform(`${current} already holds everything in ${b.name}.`)
    else review({ name: b.name, preview })
  }
  const remove = async (b: GitBranch): Promise<void> => {
    const answer = await useUiStore.getState().ask({ title: `Delete the branch ${b.name}?`, body: `Its commits are part of ${current}, so no work is lost.`, actions: [{ label: 'Delete', value: 'yes', danger: true }] })
    if (answer === 'yes') await run(window.tundra.gitDeleteBranch(b.name), `Deleted ${b.name}.`)
  }
  return (
    <section className="dock-section" aria-label="Branches">
      <ul className="versions">
        {branches.map((b) => (
          <li key={b.name}>
            <button type="button" className="version" aria-expanded={b.current ? undefined : open === b.name} disabled={b.current} onClick={() => setOpen(open === b.name ? null : b.name)}>
              <span className="grow">{b.name}</span>
              <span className="meta">{b.current ? 'in use' : b.elsewhere ? 'in another folder' : ago(Date.parse(b.at))}</span>
            </button>
            {open === b.name && !b.current && (
              <div className="version-body">
                <p className="meta">{b.message}</p>
                <div className="dock-acts">
                  {!b.elsewhere && <button type="button" className="button framed" disabled={busy} onClick={() => void run(window.tundra.gitSwitchBranch(b.name), `Now on ${b.name}.`)}>Switch to it</button>}
                  <button type="button" className="button framed" disabled={busy} onClick={() => void merge(b)}>Merge into {current}</button>
                  {!b.elsewhere && <button type="button" className="button" disabled={busy} onClick={() => void remove(b)}>Delete</button>}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <form className="commit-form" onSubmit={(e) => { e.preventDefault(); void run(window.tundra.gitCreateBranch(name.trim()), `Now on ${name.trim()}.`).then((ok) => ok && setName('')) }}>
        <input className="input" aria-label="New branch" placeholder="New branch from here" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="button framed" disabled={busy || !name.trim()}>Create</button>
      </form>
    </section>
  )
}

/** Changes put away for later, as ordinary git stashes. */
export function Asides({ asides, refresh }: { asides: SetAside[]; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<CellConflict[]>([])
  const [choices, setChoices] = useState<MergeChoices>({})
  const [busy, setBusy] = useState(false)
  const show = (hash: string | null): void => {
    setOpen(hash)
    setConflicts([])
    setChoices({})
  }
  const bring = async (s: SetAside): Promise<void> => {
    setBusy(true)
    const left = await act.guard(window.tundra.gitBringBack(s.hash, choices))
    setBusy(false)
    if (!left) return
    if (left.length) return setConflicts(left)
    useNotebookStore.getState().inform('Brought the changes back.')
    show(null)
    await refresh()
  }
  const drop = async (s: SetAside): Promise<void> => {
    const answer = await useUiStore.getState().ask({ title: 'Discard these changes?', body: `"${s.message}" is removed from git's stash.`, actions: [{ label: 'Discard', value: 'yes', danger: true }] })
    if (answer !== 'yes') return
    await act.guard(window.tundra.gitDropAside(s.hash))
    show(null)
    await refresh()
  }
  const left = conflicts.filter((c) => !choices[c.cellId]).length
  return (
    <section className="dock-section">
      <h3 className="group-name">Set aside</h3>
      <ul className="versions">
        {asides.map((s) => (
          <li key={s.hash}>
            <button type="button" className="version" disabled={busy} aria-expanded={open === s.hash} onClick={() => show(open === s.hash ? null : s.hash)}>
              <span className="grow">{s.message}</span>
              <span className="meta">{ago(Date.parse(s.at))}</span>
            </button>
            {open === s.hash && (
              <div className="version-body">
                {s.otherFiles > 0 && <p className="meta">It holds {s.otherFiles} other {s.otherFiles === 1 ? 'file' : 'files'}. Only this notebook is brought back, and the rest stays in the stash.</p>}
                {conflicts.length > 0 && <Choose cells={conflicts} here="now" there="set aside" chosen={choices} choose={(id, c) => setChoices((all) => ({ ...all, [id]: c }))} />}
                <div className="dock-acts">
                  <button type="button" className="button framed" disabled={busy || left > 0} onClick={() => void bring(s)}>{left ? `${left} to choose` : 'Bring back'}</button>
                  {s.otherFiles === 0 && <button type="button" className="button" disabled={busy} onClick={() => void drop(s)}>Discard</button>}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The remote: where this branch goes, and what is on either side as of the last fetch.
 * Pushing and pulling run real git, so they wait until the person trusts what the
 * repository would run, and ask again whenever that changes.
 */
export function Remote({ facts, refresh, review }: { facts: RemoteFacts; refresh: () => Promise<void>; review: (m: MergeState) => void }) {
  const [busy, setBusy] = useState('')
  const say = (text: string): void => useNotebookStore.getState().inform(text)
  const step = async <T,>(label: string, work: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label)
    const done = await act.guard(work())
    setBusy('')
    return done
  }
  if (!facts.remotes.length) return <p className="meta dock-lead">No remote. Push and pull appear here once one is added in a terminal: git remote add origin &lt;address&gt;</p>
  const where = facts.upstream ?? facts.remote ?? facts.remotes.join(', ')
  if (facts.trust !== 'trusted') {
    const trust = async (): Promise<void> => {
      if ((await step('Trusting', () => window.tundra.gitTrust(facts.fingerprint).then(() => true))) === true) say('Trusted this repository. Push and pull now run its own settings.')
      await refresh()
    }
    return (
      <section className="dock-section remote-trust" aria-label="Remote">
        <h3 className="group-name">Push and pull, {where}</h3>
        <p className="dock-lead say-stale">
          {facts.trust === 'changed' ? 'What this repository runs has changed since you trusted it.' : 'Pushing and pulling run real git, which runs what this repository names.'}
        </p>
        {facts.programs.length > 0 ? (
          <ul className="trust-list">{facts.programs.map((p) => <li key={p} className="mono">{p}</li>)}</ul>
        ) : (
          <p className="meta dock-lead">It names no hooks or programs of its own.</p>
        )}
        <div className="dock-acts">
          <button type="button" className="button framed" disabled={Boolean(busy)} onClick={() => void trust()}>Trust this repository</button>
        </div>
      </section>
    )
  }
  const fetch = async (): Promise<RemoteFacts | undefined> => {
    const f = await step('Fetching', () => window.tundra.gitFetch())
    await refresh()
    return f
  }
  const pull = async (): Promise<void> => {
    const f = await fetch()
    if (!f) return
    if (!f.upstream) return say(`This branch follows nothing on ${f.remote ?? 'the remote'} yet. Push it first.`)
    if (!f.behind) return say(`Up to date with ${f.upstream}.`)
    const preview = await step('Pulling', () => window.tundra.gitMergePreview(f.upstream!, {}))
    if (!preview) return
    if (preview.kind === 'nothing') say(`Up to date with ${f.upstream}.`)
    else review({ name: f.upstream, preview })
  }
  const push = async (): Promise<void> => {
    const n = facts.ahead
    if ((await step('Pushing', () => window.tundra.gitPush().then(() => true))) === true) say(facts.upstream ? `Pushed ${n} ${n === 1 ? 'commit' : 'commits'} to ${facts.upstream}.` : `Pushed ${facts.branch} to ${facts.remote}.`)
    await refresh()
  }
  const untrust = async (): Promise<void> => {
    await act.guard(window.tundra.gitUntrust())
    await refresh()
  }
  return (
    <section className="dock-section" aria-label="Remote">
      <p className="dock-lead remote-line">
        <b>{where}</b>
        <span className="meta">
          {facts.upstream ? (facts.ahead || facts.behind ? `${facts.ahead} to push, ${facts.behind} to pull, as of the last fetch` : 'the same, as of the last fetch') : 'not pushed yet'}
        </span>
      </p>
      {busy && <p className="meta dock-lead" role="status">{busy}</p>}
      <div className="dock-acts">
        <button type="button" className="button framed" disabled={Boolean(busy)} onClick={() => void pull()}>Pull</button>
        <button type="button" className="button framed" disabled={Boolean(busy) || (Boolean(facts.upstream) && facts.ahead === 0)} onClick={() => void push()}>Push</button>
        <button type="button" className="button" disabled={Boolean(busy)} onClick={() => void fetch()}>Fetch</button>
        <button type="button" className="link" disabled={Boolean(busy)} onClick={() => void untrust()}>Stop trusting</button>
      </div>
    </section>
  )
}
