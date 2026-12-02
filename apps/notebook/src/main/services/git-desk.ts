import type { CellChange, CellConflict, GitBranch, GitCommit, GitStatus, MergeChoices, MergePreview, RemoteFacts, SetAside } from '@shared/history'
import type { NotebookCell } from '@shared/types'
import type { CellHistory } from './cell-history'
import type { GitBranches, OpenNotebook } from './git-branches'
import type { GitRemote } from './git-remote'
import type { GitService } from './git-service'
import type { PyCopy } from './py-copy'
import type { NotebookSession, SessionManager } from './session-manager'

export interface GitDeskOptions {
  sessions: SessionManager
  git: GitService
  branches: GitBranches
  remote: GitRemote
  copy: PyCopy
  history: CellHistory
  vaultRoot: () => string
  isBusy: (sessionId: string) => boolean
}

type Choices = Record<string, MergeChoices>

/** Git for notebooks that are open, the same for the person and for agents. */
export class GitDesk {
  constructor(private readonly o: GitDeskOptions) {}

  status(sess: NotebookSession): Promise<GitStatus> {
    return this.o.git.status(this.path(sess), sess.store.serializeDocument(), this.o.vaultRoot())
  }

  async init(sess: NotebookSession): Promise<void> {
    const { initAt } = await this.status(sess)
    if (!initAt) throw new Error('This notebook is already in a repository.')
    await this.o.git.init(initAt)
  }

  log = async (sess: NotebookSession): Promise<GitCommit[]> => this.o.git.log(this.path(sess))
  changesIn = async (sess: NotebookSession, hash: string): Promise<CellChange[]> => this.o.git.changesIn(this.path(sess), hash)
  branches = async (sess: NotebookSession): Promise<GitBranch[]> => this.o.branches.list(this.path(sess))
  createBranch = async (sess: NotebookSession, name: string): Promise<void> => this.o.branches.create(this.path(sess), name)
  deleteBranch = async (sess: NotebookSession, name: string): Promise<void> => this.o.branches.remove(this.path(sess), name)
  remote = async (sess: NotebookSession): Promise<RemoteFacts> => this.o.remote.facts(this.path(sess))
  trust = async (sess: NotebookSession, fingerprint: string): Promise<void> => this.o.remote.trust(this.path(sess), fingerprint)
  untrust = async (sess: NotebookSession): Promise<void> => this.o.remote.forget(this.path(sess))
  fetch = async (sess: NotebookSession): Promise<RemoteFacts> => this.o.remote.fetch(this.path(sess))
  push = async (sess: NotebookSession): Promise<void> => this.o.remote.push(this.path(sess))
  asides = async (sess: NotebookSession): Promise<SetAside[]> => this.o.branches.asides(this.path(sess))
  dropAside = async (sess: NotebookSession, hash: string): Promise<void> => this.o.branches.dropAside(this.path(sess), hash)

  async commit(sess: NotebookSession, message: string): Promise<GitCommit> {
    const path = this.path(sess)
    await sess.store.saveFile(path)
    return this.o.git.commit(path, sess.store.serializeDocument(), message)
  }

  async restore(sess: NotebookSession, hash: string): Promise<void> {
    this.idle(sess)
    this.replace(sess, await this.unchanged(sess, this.o.git.show(this.path(sess), hash)))
  }

  /** What another program wrote to the .nb.py. */
  async take(sess: NotebookSession): Promise<void> {
    const path = this.path(sess)
    this.idle(sess)
    const theirs = await this.unchanged(sess, this.o.copy.take(path))
    await this.adopt(sess, path, theirs.raw, theirs.agree)
  }

  async keepMine(sess: NotebookSession): Promise<void> {
    const path = this.path(sess)
    // What is replaced in the file stays in the history of its cells
    const doc = sess.store.getDocument()
    const here = new Map(doc.cells.map((c) => [c.id, c.source]))
    const theirs = sess.store.readCells((await this.o.copy.take(path)).raw)
    theirs.forEach((c, i) => {
      if (here.get(c.id) !== c.source) this.o.history.checkpoint(doc.id, c, here.has(c.id) ? 'restored' : 'deleted', i)
    })
    await this.o.copy.keepMine(path, sess.store.serializeDocument())
  }

  /** Names of open notebooks that kept their cells because the person changed or ran them meanwhile. */
  async switchBranch(sess: NotebookSession, name: string): Promise<string[]> {
    const path = this.path(sess)
    await this.o.branches.switch(path, name, await this.settled())
    return this.follow()
  }

  async previewMerge(sess: NotebookSession, name: string, choices: Choices): Promise<MergePreview> {
    const path = this.path(sess)
    // Only a look: the open notebooks as they are, nothing saved
    return this.o.branches.preview(path, name, choices, await this.settled(false))
  }

  async merge(sess: NotebookSession, name: string, choices: Choices, head: string, other: string): Promise<string[]> {
    const path = this.path(sess)
    await this.o.branches.merge(path, name, choices, head, other, await this.settled())
    return this.follow()
  }

  async setAside(sess: NotebookSession, message: string): Promise<void> {
    const path = this.path(sess)
    await this.settled()
    const { raw } = await this.unchanged(sess, this.o.branches.setAside(path, sess.store.serializeDocument(), message), (done) => this.o.branches.dropAside(path, done.hash))
    await this.adopt(sess, path, raw)
  }

  /** The cells still to choose between; none means it is back. */
  async bringBack(sess: NotebookSession, hash: string, choices: MergeChoices): Promise<CellConflict[]> {
    const path = this.path(sess)
    await this.settled()
    const r = await this.unchanged(sess, this.o.branches.bringBack(path, sess.store.serializeDocument(), hash, choices))
    if (r.raw === null) return r.conflicts
    await this.adopt(sess, path, r.raw)
    // One that holds other files stays, for a terminal
    await this.o.branches.dropAside(path, hash).catch(() => {})
    return []
  }

  /** The person may type while git works. What they typed then wins, and the rest can be tried again. */
  private async unchanged<T>(sess: NotebookSession, work: Promise<T>, undo?: (done: T) => Promise<void>): Promise<T> {
    const stamp = sess.store.stamp()
    const done = await work
    if (sess.store.stamp() === stamp && !this.o.isBusy(sess.sessionId)) return done
    await undo?.(done)
    throw new Error('The notebook changed meanwhile. Nothing was replaced; try again.')
  }

  private idle(sess: NotebookSession): void {
    if (this.o.isBusy(sess.sessionId)) throw new Error(`${sess.store.getDocument().name} is running. Wait for it or stop it first.`)
  }

  private path(sess: NotebookSession): string {
    const path = sess.store.getDocument().filePath
    if (!path) throw new Error('Save this notebook first.')
    return path
  }

  /** Another version of the notebook. Replaced code stays in History, and output finds its cell again. */
  private replace(sess: NotebookSession, raw: string): void {
    const doc = sess.store.getDocument()
    const here = new Set(doc.cells.map((c) => c.id))
    const cells = sess.store.cellsFrom(raw).map((c): NotebookCell => {
      const kept = here.has(c.id) || c.cell_type !== 'code' ? null : this.o.history.keptOutputs(doc.id, c.id)
      return kept ? { ...c, outputs: kept.outputs, execution_count: kept.execution_count, metadata: { ...c.metadata, tundra: { ...kept.metadata?.tundra, ...c.metadata.tundra } } } : c
    })
    const stays = new Set(cells.map((c) => c.id))
    this.o.history.keepOutputs(doc.id, doc.cells.filter((c) => !stays.has(c.id)))
    this.o.history.keepAll(doc, cells)
    sess.store.replaceCells(cells)
  }

  private async adopt(sess: NotebookSession, path: string, raw: string, agree?: () => void): Promise<void> {
    this.replace(sess, raw)
    sess.store.adoptMetadata(raw)
    await sess.store.saveFile(path)
    agree?.()
    await this.o.copy.sync(path, sess.store.serializeDocument())
  }

  /** Every open notebook, saved. Cells must not be replaced under a run. */
  private async settled(save = true): Promise<OpenNotebook[]> {
    const out: OpenNotebook[] = []
    for (const id of this.o.sessions.listSessionIds()) {
      const { store } = this.o.sessions.getSession(id)!
      const { filePath, name } = store.getDocument()
      if (!filePath) continue
      if (this.o.isBusy(id)) throw new Error(`${name} is running. Wait for it or stop it first.`)
      if (save && store.getDocument().dirty) await store.saveFile(filePath)
      out.push({ path: filePath, raw: store.serializeDocument() })
    }
    return out
  }

  /** After git changed files: notebooks nobody touched meanwhile follow theirs. The Git panel asks about the rest. */
  private async follow(): Promise<string[]> {
    const kept: string[] = []
    for (const id of this.o.sessions.listSessionIds()) {
      const sess = this.o.sessions.getSession(id)
      const path = sess?.store.getDocument().filePath
      if (!sess || !path) continue
      if (sess.store.getDocument().dirty || this.o.isBusy(id)) {
        kept.push(sess.store.getDocument().name)
        continue
      }
      const stamp = sess.store.stamp()
      const rendered = await this.o.copy.render(sess.store.serializeDocument()).catch(() => null)
      if (rendered === null || (await this.o.copy.state(path, rendered)).kind !== 'theirs') continue
      const theirs = await this.o.copy.take(path).catch(() => null)
      if (theirs && sess.store.stamp() === stamp && !this.o.isBusy(id)) await this.adopt(sess, path, theirs.raw, theirs.agree)
      else if (theirs) kept.push(sess.store.getDocument().name)
    }
    return kept
  }
}
