import { useCallback, useEffect, useRef, useState } from 'react'
import type { CellChange, GitBranch, GitCommit, GitStatus, RemoteFacts, SetAside } from '@shared/history'
import * as act from '@renderer/lib/actions'
import { tilde } from '@renderer/lib/format'
import { ago } from '@renderer/lib/vault-view'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { Diff } from './Diff'
import { Asides, Branches, MergeReview, Remote, type MergeState } from './GitBranches'

const KIND = { added: 'Added', removed: 'Removed', changed: 'Changed', moved: 'Moved' }

function Changes({ changes, live }: { changes: CellChange[]; live: boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  const cells = useNotebookStore((s) => s.doc?.cells)
  return (
    <ul className="versions">
      {changes.map((c) => {
        const number = live ? (cells?.findIndex((x) => x.id === c.cellId) ?? -1) + 1 : 0
        const key = `${c.kind}-${c.cellId}`
        return (
          <li key={key}>
            <button type="button" className="version" aria-expanded={c.kind === 'moved' ? undefined : open === key} onClick={() => { setOpen(open === key ? null : key); if (number) useUiStore.getState().select(c.cellId) }}>
              <span className="version-kind">{KIND[c.kind]}</span>
              <code className="grow">{(c.after || c.before).trim().split('\n')[0] || 'empty cell'}</code>
              {number > 0 && <span className="meta">cell {number}</span>}
            </button>
            {open === key && c.kind !== 'moved' && <div className="version-body"><Diff before={c.before} after={c.after} /></div>}
          </li>
        )
      })}
    </ul>
  )
}

function Commit({ commit, restore }: { commit: GitCommit; restore: (c: GitCommit) => void }) {
  const [open, setOpen] = useState(false)
  const [changes, setChanges] = useState<CellChange[] | null>(null)
  useEffect(() => {
    if (open && !changes) void act.guard(window.tundra.gitChangesIn(commit.hash)).then((c) => (c ? setChanges(c) : setOpen(false)))
  }, [open, changes, commit.hash])
  return (
    <li>
      <button type="button" className="version commit" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="grow">{commit.message}</span>
        <span className="meta">{ago(Date.parse(commit.at))}</span>
      </button>
      {open && (
        <div className="version-body">
          <p className="meta">
            <span className="mono">{commit.hash.slice(0, 7)}</span>, {commit.author}
          </p>
          {changes === null ? <p className="meta">Reading</p> : changes.length ? <Changes changes={changes} live={false} /> : <p className="meta">No cell changed.</p>}
          <div className="dock-acts">
            <button type="button" className="button framed" onClick={() => restore(commit)}>Restore this version</button>
            <button type="button" className="button" onClick={() => void act.copyText(commit.hash, 'Commit hash')}>Copy hash</button>
          </div>
        </div>
      )}
    </li>
  )
}

/** The whole notebook in git. Single cells are in History. */
export function GitPanel() {
  const path = useNotebookStore((s) => s.doc?.filePath)
  const cells = useNotebookStore((s) => s.doc?.cells)
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [log, setLog] = useState<GitCommit[]>([])
  const [branches, setBranches] = useState<GitBranch[]>([])
  const [asides, setAsides] = useState<SetAside[]>([])
  const [remote, setRemote] = useState<RemoteFacts | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [merging, setMerging] = useState<MergeState | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const latest = useRef(0)
  const refresh = useCallback(async () => {
    if (!path) return
    const asked = path
    const mine = ++latest.current
    const stale = (): boolean => mine !== latest.current || useNotebookStore.getState().doc?.filePath !== asked
    try {
      const s = await window.tundra.gitStatus()
      const [commits, all, aside, far] = s.root
        ? await Promise.all([window.tundra.gitLog(), window.tundra.gitBranches(), window.tundra.gitAsides(), window.tundra.gitRemote().catch(() => null)])
        : [[], [], [], null]
      if (stale()) return
      setRemote(far)
      setStatus(s)
      setLog(commits)
      setBranches(all)
      setAsides(aside)
      setProblem('')
    } catch (err) {
      if (!stale()) setProblem(act.readable(err))
    }
  }, [path])
  useEffect(() => {
    if (!path) return
    const t = setTimeout(() => void refresh(), 500)
    return () => clearTimeout(t)
  }, [path, cells, refresh])
  useEffect(() => {
    const on = (): void => void refresh()
    window.addEventListener('focus', on)
    return () => window.removeEventListener('focus', on)
  }, [refresh])

  if (!path) return <p className="meta">Save this notebook to keep it in git.</p>
  if (problem) return <p className="meta" role="status">{problem}</p>
  if (!status) return <p className="meta" role="status">Reading the repository</p>
  if (!status.available) return <p className="meta">Git was not found on this machine. Cell history works without it.</p>
  if (!status.root) {
    return (
      <>
        <p className="dock-lead">{status.blocked ?? 'This notebook is not in a repository.'}</p>
        {status.initAt && (
          <>
            <p className="meta dock-lead">A repository in {tilde(status.initAt)} keeps whole versions of the notebooks there. Nothing is sent anywhere.</p>
            <button type="button" className="button primary" onClick={() => void act.guard(window.tundra.gitInit()).then(refresh)}>Create repository</button>
          </>
        )}
      </>
    )
  }

  if (merging) return <MergeReview state={merging} into={status.branch} own={status.path} done={async () => { setMerging(null); await refresh() }} />

  const { outside, file } = status
  const setAside = async (): Promise<void> => {
    setBusy(true)
    const ok = await act.guard(window.tundra.gitSetAside(message.trim()).then(() => true))
    setBusy(false)
    if (!ok) return
    setMessage('')
    useNotebookStore.getState().inform('Set the changes aside.')
    await refresh()
  }
  const settle = async (done: Promise<void>, said: string): Promise<void> => {
    setBusy(true)
    const ok = await act.guard(done.then(() => true))
    setBusy(false)
    if (ok) useNotebookStore.getState().inform(said)
    await refresh()
  }
  const take = (): Promise<void> => settle(window.tundra.gitTake(), `Took the changes from ${file}.`)
  const keepMine = async (): Promise<void> => {
    const answer = await useUiStore.getState().ask({
      title: `Replace ${file}?`,
      body: 'It becomes what this notebook says. The code it holds now stays in the History of its cells.',
      actions: [{ label: 'Replace', value: 'yes' }]
    })
    if (answer === 'yes') await settle(window.tundra.gitKeepMine(), `Replaced ${file}.`)
  }

  const changed = status.changes.length > 0 || status.otherChanges || !status.tracked || Boolean(status.replaces)
  const count = status.changes.length
  const suggestion = !status.tracked
    ? 'Add this notebook'
    : count
      ? `Change ${count} ${count === 1 ? 'cell' : 'cells'}`
      : status.replaces ? `Keep the notebook as ${status.file}` : 'Change notebook settings'
  const commit = async (): Promise<void> => {
    setBusy(true)
    const done = await act.guard(window.tundra.gitCommit(message.trim() || suggestion))
    setBusy(false)
    if (!done) return
    setMessage('')
    useNotebookStore.getState().inform(`Committed ${done.hash.slice(0, 7)}.`)
    await refresh()
  }
  const restore = async (c: GitCommit): Promise<void> => {
    const answer = await useUiStore.getState().ask({
      title: 'Restore this version?',
      body: `The notebook's cells become those of "${c.message}". Code that is replaced or removed stays in History. Output stays, and is marked old where the code is different.`,
      actions: [{ label: 'Restore', value: 'yes' }]
    })
    if (answer !== 'yes') return
    await act.guard(window.tundra.gitRestore(c.hash))
    await refresh()
  }

  return (
    <>
      <p className="dock-lead branch-line">
        {branches.length ? (
          <button type="button" className="button framed" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>{status.branch}</button>
        ) : (
          <b>{status.branch}</b>
        )}
        <span className="meta">in {tilde(status.root)}</span>
      </p>
      {choosing && branches.length > 0 && <Branches branches={branches} current={status.branch} refresh={refresh} review={setMerging} />}
      {remote && <Remote facts={remote} refresh={refresh} review={setMerging} />}
      {status.blocked && <p className="dock-lead say-stale">{status.blocked} Finish it in a terminal before committing here.</p>}
      {outside?.kind === 'conflict' && <p className="dock-lead say-stale">{file} holds marks from a merge. Choose between them in an editor; then take the result here.</p>}
      {outside?.kind === 'foreign' && <p className="dock-lead say-stale">{file} cannot be read as this notebook. Move it away to commit.</p>}
      {(outside?.kind === 'theirs' || outside?.kind === 'both') && (
        <section>
          <p className="dock-lead say-stale">
            {outside.kind === 'theirs' ? `${file} was changed outside Tundra.` : `${file} and this notebook differ, and both may hold new work.`}
          </p>
          {outside.changes.length > 0 ? <Changes changes={outside.changes} live /> : <p className="meta dock-lead">Only notebook settings differ.</p>}
          <div className="dock-acts">
            <button type="button" className="button framed" disabled={busy} onClick={() => void take()}>Take from {file}</button>
            <button type="button" className="button" disabled={busy} onClick={() => void keepMine()}>Keep this notebook</button>
          </div>
        </section>
      )}
      {outside ? null : changed ? (
        <>
          {status.replaces && <p className="meta dock-lead">Git holds {status.replaces}. From the next commit it holds {file} instead, and {status.replaces} stays on this machine.</p>}
          {count > 0 && status.tracked && <Changes changes={status.changes} live />}
          {!status.tracked && <p className="meta dock-lead">Not committed yet, {cells?.length ?? 0} cells.</p>}
          <form className="commit-form" onSubmit={(e) => { e.preventDefault(); void commit() }}>
            <input className="input" aria-label="Commit message" placeholder={suggestion} value={message} maxLength={200} onChange={(e) => setMessage(e.target.value)} />
            <button type="submit" className="button primary" disabled={busy || Boolean(status.blocked)}>Commit</button>
            {status.tracked && file.endsWith('.py') && !status.replaces && <button type="button" className="button framed" disabled={busy || Boolean(status.blocked)} onClick={() => void setAside()}>Set aside</button>}
          </form>
        </>
      ) : (
        <p className="meta dock-lead">Nothing has changed since the last commit.</p>
      )}
      <p className="meta dock-lead">
        {file.endsWith('.py')
          ? `Git keeps ${file}: code and text, as Python. Output stays in the notebook, which git does not track.`
          : 'Commits hold code and text, not output, so a terminal shows a notebook that has run as modified.'}
      </p>
      {asides.length > 0 && <Asides asides={asides} refresh={refresh} />}
      {log.length > 0 && (
        <section className="dock-section">
          <h3 className="group-name">Versions</h3>
          <ul className="versions">{log.map((c) => <Commit key={c.hash} commit={c} restore={(x) => void restore(x)} />)}</ul>
        </section>
      )}
    </>
  )
}
