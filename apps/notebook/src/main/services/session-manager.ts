import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import type { KernelStatus, NotebookDocument, SessionSummary } from '@shared/types'
import { NotebookStore } from '../notebookStore'
import { PersistenceService, sameFile } from './persistence-service'

export interface NotebookSession {
  sessionId: string
  store: NotebookStore
  kernelStatus: KernelStatus
  pythonPath: string | null
  kernelspecName: string | null
  /** The name of the machine it runs on, when not this one. */
  remote: string | null
  /** The kernel there was already running, and is the person's: leaving never stops it. */
  joined: boolean
  kernelPid: number | null
  /** Changes whenever the kernel's memory starts over; null when there is none. */
  kernelLifeId: string | null
}

export interface SessionManagerOptions {
  persistence?: PersistenceService
  autosaveDelayMs?: number
}

export class SessionManager extends EventEmitter {
  private sessions = new Map<string, NotebookSession>()
  private activeSessionId: string
  private persistence?: PersistenceService
  private autosaveDelayMs: number
  private lastSummaries = ''
  private lastPersisted = new Map<string, string>()

  constructor(options: SessionManagerOptions = {}) {
    super()
    this.persistence = options.persistence
    this.autosaveDelayMs = options.autosaveDelayMs ?? 2500
    const initial = this.createSession()
    this.activeSessionId = initial.sessionId
  }

  createSession(): NotebookSession {
    const sessionId = randomUUID()
    const store = new NotebookStore({
      persistence: this.persistence,
      autosaveDelayMs: this.autosaveDelayMs
    })

    const session: NotebookSession = {
      sessionId,
      store,
      kernelStatus: 'disconnected',
      pythonPath: null,
      kernelspecName: null,
      remote: null,
      joined: false,
      kernelPid: null,
      kernelLifeId: null
    }

    store.on('change', (doc: NotebookDocument) => {
      this.syncSessionPersistence(session)
      this.emit('session_document_changed', { sessionId, doc })
      if (sessionId === this.activeSessionId) {
        this.emit('active_document_changed', doc)
      }
      this.emitSessionsChanged()
    })

    this.sessions.set(sessionId, session)
    this.activeSessionId = sessionId
    this.syncSessionPersistence(session)
    this.emit('active_document_changed', store.getDocument())
    this.emitSessionsChanged()
    return session
  }

  private opening: Promise<unknown> = Promise.resolve()

  /** One open at a time: two would take the same empty tab while the first is still being read. */
  openFileInSession(filePath: string, createNewSession = true): Promise<NotebookSession> {
    const next = this.opening.then(() => this.openNow(filePath, createNewSession))
    this.opening = next.catch(() => {})
    return next
  }

  private async openNow(filePath: string, createNewSession: boolean): Promise<NotebookSession> {
    // If file is already open in an existing session, focus it instead of duplicating
    for (const existing of this.sessions.values()) {
      if (sameFile(existing.store.getDocument().filePath, filePath)) {
        this.setActiveSession(existing.sessionId)
        return existing
      }
    }

    const active = this.getActiveSession()
    const canReuseActive =
      !createNewSession ||
      (active.store.getDocument().filePath === null &&
        !active.store.getDocument().dirty &&
        // A live kernel already belongs to another folder
        active.kernelStatus === 'disconnected')

    const target = canReuseActive ? active : this.placeholderOrNew()
    try {
      await target.store.openFile(filePath)
    } catch (err) {
      this.setActiveSession(active.sessionId)
      throw err
    }
    this.setActiveSession(target.sessionId)
    return target
  }

  /** An untouched untitled session is only a stand-in, so use it before adding another. */
  placeholderOrNew(): NotebookSession {
    for (const sess of this.sessions.values()) {
      const doc = sess.store.getDocument()
      if (doc.filePath === null && !doc.dirty && sess.kernelStatus === 'disconnected') return sess
    }
    return this.createSession()
  }

  getSession(sessionId: string): NotebookSession | undefined {
    return this.sessions.get(sessionId)
  }

  getActiveSession(): NotebookSession {
    const sess = this.sessions.get(this.activeSessionId)
    if (sess) return sess
    const first = this.sessions.values().next().value
    if (first) {
      this.activeSessionId = first.sessionId
      return first
    }
    return this.createSession()
  }

  getActiveSessionId(): string {
    return this.getActiveSession().sessionId
  }

  setActiveSession(sessionId: string): NotebookSession {
    const sess = this.sessions.get(sessionId)
    if (!sess) {
      throw new Error(`Session '${sessionId}' not found`)
    }
    this.activeSessionId = sessionId
    this.emit('active_document_changed', sess.store.getDocument())
    this.emitSessionsChanged()
    return sess
  }

  updateKernelState(
    sessionId: string,
    patch: Partial<Pick<NotebookSession, 'kernelStatus' | 'pythonPath' | 'kernelspecName' | 'remote' | 'joined' | 'kernelPid' | 'kernelLifeId'>>
  ): void {
    const sess = this.sessions.get(sessionId)
    if (!sess) return
    if (patch.kernelStatus !== undefined) sess.kernelStatus = patch.kernelStatus
    if (patch.pythonPath !== undefined) sess.pythonPath = patch.pythonPath
    if (patch.kernelspecName !== undefined) sess.kernelspecName = patch.kernelspecName
    if (patch.remote !== undefined) sess.remote = patch.remote
    if (patch.joined !== undefined) sess.joined = patch.joined
    if (patch.kernelPid !== undefined) sess.kernelPid = patch.kernelPid
    const gone = patch.kernelStatus === 'dead' || patch.kernelStatus === 'disconnected'
    const life = gone ? null : patch.kernelLifeId
    if (life !== undefined && life !== sess.kernelLifeId) {
      sess.kernelLifeId = life
      this.emit('kernel_life_changed', sessionId)
    }
    this.syncSessionPersistence(sess)
    this.emitSessionsChanged()
  }

  closeSession(sessionId: string): boolean {
    const sess = this.sessions.get(sessionId)
    if (!sess) return false
    sess.store.dispose()
    this.sessions.delete(sessionId)
    this.persistence?.deleteSession(sessionId)
    this.lastPersisted.delete(sessionId)
    this.emit('session_closed', sessionId)

    if (this.sessions.size === 0) {
      this.createSession()
    } else if (this.activeSessionId === sessionId) {
      const next = this.sessions.values().next().value as NotebookSession
      this.activeSessionId = next.sessionId
      this.emit('active_document_changed', next.store.getDocument())
    }
    this.emitSessionsChanged()
    return true
  }

  listSessionIds(): string[] {
    return Array.from(this.sessions.keys())
  }

  listSummaries(getQueuedCount?: (sessionId: string) => number): SessionSummary[] {
    return Array.from(this.sessions.values()).map((sess) => {
      const doc = sess.store.getDocument()
      return {
        sessionId: sess.sessionId,
        notebookId: doc.id,
        name: doc.name,
        filePath: doc.filePath,
        dirty: doc.dirty,
        kernelStatus: sess.kernelStatus,
        pythonPath: sess.pythonPath,
        remote: sess.remote,
        joined: sess.joined,
        kernelPid: sess.kernelPid,
        queuedCount: getQueuedCount ? getQueuedCount(sess.sessionId) : 0,
        isActive: sess.sessionId === this.activeSessionId
      }
    })
  }

  /** Two tabs on one file would silently overwrite each other. */
  assertNotOpenElsewhere(filePath: string, sessionId: string): void {
    for (const sess of this.sessions.values()) {
      if (sess.sessionId !== sessionId && sameFile(sess.store.getDocument().filePath, filePath)) {
        throw new Error('That notebook is open in another tab. Close it there first.')
      }
    }
  }

  /** Keep pending edits before quitting. */
  async flushAll(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.sessions.values())
        .map((s) => s.store.flush())
    )
  }

  disposeAll(): void {
    for (const sess of this.sessions.values()) {
      sess.store.dispose()
    }
  }

  private syncSessionPersistence(sess: NotebookSession): void {
    const doc = sess.store.getDocument()
    const key = [doc.id, doc.filePath, doc.name, sess.pythonPath, sess.kernelspecName, sess.kernelStatus].join('\n')
    if (this.lastPersisted.get(sess.sessionId) === key) return
    this.lastPersisted.set(sess.sessionId, key)
    this.persistence?.upsertSession({
      sessionId: sess.sessionId,
      filePath: doc.filePath,
      pythonPath: sess.pythonPath,
      kernelspecName: sess.kernelspecName,
      metadata: {
        notebookId: doc.id,
        name: doc.name,
        kernelStatus: sess.kernelStatus
      }
    })
  }

  /** Typing changes the document, not the tab, so most calls have nothing new to say. */
  private emitSessionsChanged(): void {
    const key = JSON.stringify(this.listSummaries())
    if (key === this.lastSummaries) return
    this.lastSummaries = key
    this.emit('sessions_changed', this.listSummaries())
  }
}
