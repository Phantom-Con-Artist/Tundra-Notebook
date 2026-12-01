import { randomUUID } from 'crypto'
import { existsSync, realpathSync, mkdirSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { DatabaseSync } from 'node:sqlite'
import { titleOfChat, type AgentId, type ChatInfo, type ChatSave } from '@shared/agent'

export interface RecentNotebookRecord {
  filePath: string
  name: string
  lastOpenedAt: string
  lastKernelPythonPath: string | null
  metadata: Record<string, unknown>
}

export interface SessionMetadataRecord {
  sessionId: string
  filePath: string | null
  pythonPath: string | null
  kernelspecName: string | null
  createdAt: string
  updatedAt: string
  metadata: Record<string, unknown>
}

export interface RecoverySnapshotRecord {
  notebookId: string
  filePath: string | null
  name: string
  payloadJson: string
  updatedAt: string
}

/** Two names for one file are one notebook. */
export function sameFile(a: string | null, b: string): boolean {
  if (a === null) return false
  if (a === b) return true
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return false
  }
}

export class PersistenceService {
  private db: DatabaseSync
  private closed = false

  constructor(dbPath?: string) {
    const resolvedPath = dbPath ?? join(homedir(), '.tundra-notebook', 'tundra.db')
    if (resolvedPath !== ':memory:') {
      mkdirSync(dirname(resolvedPath), { recursive: true })
    }
    this.db = new DatabaseSync(resolvedPath)
    this.initialize()
  }

  private initialize(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS recent_notebooks (
        file_path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        last_opened_at TEXT NOT NULL,
        last_kernel_python_path TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS preferences (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        file_path TEXT,
        python_path TEXT,
        kernelspec_name TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS recovery_snapshots (
        notebook_id TEXT PRIMARY KEY,
        file_path TEXT,
        name TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notebook_identity (
        file_path TEXT PRIMARY KEY,
        file_id TEXT,
        notebook_id TEXT NOT NULL
      );
    `)
  }

  getDatabase(): DatabaseSync {
    return this.db
  }

  // --- Notebook identity ---

  /**
   * `fileId` is what the file claims. A copy carries its original's ID, so it
   * gets a new one while the original still exists; a moved file keeps its ID.
   */
  resolveNotebookId(filePath: string, fileId: string | null): string {
    const known = this.db
      .prepare('SELECT file_id, notebook_id FROM notebook_identity WHERE file_path = ?')
      .get(filePath) as { file_id: string | null; notebook_id: string } | undefined
    if (known && known.file_id === fileId) return known.notebook_id

    let notebookId = fileId ?? randomUUID()
    if (fileId) {
      const others = this.db
        .prepare('SELECT file_path FROM notebook_identity WHERE notebook_id = ? AND file_path <> ?')
        .all(fileId, filePath) as Array<{ file_path: string }>
      // Another name for this same file is not a copy of it
      if (others.some((o) => existsSync(o.file_path) && !sameFile(o.file_path, filePath))) notebookId = randomUUID()
    }
    this.recordNotebookId(filePath, fileId, notebookId)
    return notebookId
  }

  recordNotebookId(filePath: string, fileId: string | null, notebookId: string): void {
    this.db
      .prepare(
        `INSERT INTO notebook_identity (file_path, file_id, notebook_id) VALUES (?, ?, ?)
         ON CONFLICT(file_path) DO UPDATE SET file_id = excluded.file_id, notebook_id = excluded.notebook_id`
      )
      .run(filePath, fileId, notebookId)
  }

  // --- Recent Notebooks ---

  upsertRecentNotebook(
    filePath: string,
    name: string,
    lastKernelPythonPath?: string | null,
    metadata: Record<string, unknown> = {}
  ): void {
    const now = new Date().toISOString()
    const stmt = this.db.prepare(`
      INSERT INTO recent_notebooks (file_path, name, last_opened_at, last_kernel_python_path, metadata_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(file_path) DO UPDATE SET
        name = excluded.name,
        last_opened_at = excluded.last_opened_at,
        last_kernel_python_path = COALESCE(excluded.last_kernel_python_path, recent_notebooks.last_kernel_python_path),
        metadata_json = excluded.metadata_json
    `)
    stmt.run(filePath, name, now, lastKernelPythonPath ?? null, JSON.stringify(metadata))
  }

  listRecentNotebooks(limit = 20): RecentNotebookRecord[] {
    const stmt = this.db.prepare(`
      SELECT file_path, name, last_opened_at, last_kernel_python_path, metadata_json
      FROM recent_notebooks
      ORDER BY last_opened_at DESC
      LIMIT ?
    `)
    const rows = stmt.all(limit) as Array<{
      file_path: string
      name: string
      last_opened_at: string
      last_kernel_python_path: string | null
      metadata_json: string
    }>
    return rows.map((row) => ({
      filePath: row.file_path,
      name: row.name,
      lastOpenedAt: row.last_opened_at,
      lastKernelPythonPath: row.last_kernel_python_path,
      metadata: safeJsonParse(row.metadata_json, {})
    }))
  }

  removeRecentNotebook(filePath: string): void {
    this.db.prepare('DELETE FROM recent_notebooks WHERE file_path = ?').run(filePath)
  }

  /** A notebook file was renamed: its place in recents and its identity follow it. */
  moveNotebook(from: string, to: string, name: string): void {
    if (from === to) {
      this.db.prepare('UPDATE recent_notebooks SET name = ? WHERE file_path = ?').run(name, from)
      return
    }
    this.db.prepare('DELETE FROM recent_notebooks WHERE file_path = ?').run(to)
    this.db.prepare('UPDATE recent_notebooks SET file_path = ?, name = ? WHERE file_path = ?').run(to, name, from)
    this.db.prepare('DELETE FROM notebook_identity WHERE file_path = ?').run(to)
    this.db.prepare('UPDATE notebook_identity SET file_path = ? WHERE file_path = ?').run(to, from)
  }

  // --- Preferences ---

  setPreference<T>(key: string, value: T): void {
    const now = new Date().toISOString()
    this.db
      .prepare(
        `
      INSERT INTO preferences (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `
      )
      .run(key, JSON.stringify(value), now)
  }

  getPreference<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare('SELECT value_json FROM preferences WHERE key = ?')
      .get(key) as { value_json: string } | undefined
    if (!row) return fallback
    return safeJsonParse(row.value_json, fallback)
  }

  getAllPreferences(): Record<string, unknown> {
    const rows = this.db
      .prepare('SELECT key, value_json FROM preferences')
      .all() as Array<{ key: string; value_json: string }>
    const result: Record<string, unknown> = {}
    for (const row of rows) {
      result[row.key] = safeJsonParse(row.value_json, null)
    }
    return result
  }

  // --- Session Metadata ---

  upsertSession(record: {
    sessionId: string
    filePath?: string | null
    pythonPath?: string | null
    kernelspecName?: string | null
    metadata?: Record<string, unknown>
  }): void {
    if (this.closed) return
    const now = new Date().toISOString()
    this.db
      .prepare(
        `
      INSERT INTO sessions (session_id, file_path, python_path, kernelspec_name, created_at, updated_at, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        file_path = excluded.file_path,
        python_path = excluded.python_path,
        kernelspec_name = excluded.kernelspec_name,
        updated_at = excluded.updated_at,
        metadata_json = excluded.metadata_json
    `
      )
      .run(
        record.sessionId,
        record.filePath ?? null,
        record.pythonPath ?? null,
        record.kernelspecName ?? null,
        now,
        now,
        JSON.stringify(record.metadata ?? {})
      )
  }

  listSessions(): SessionMetadataRecord[] {
    const rows = this.db
      .prepare(
        `
      SELECT session_id, file_path, python_path, kernelspec_name, created_at, updated_at, metadata_json
      FROM sessions
      ORDER BY updated_at DESC
    `
      )
      .all() as Array<{
      session_id: string
      file_path: string | null
      python_path: string | null
      kernelspec_name: string | null
      created_at: string
      updated_at: string
      metadata_json: string
    }>
    return rows.map((row) => ({
      sessionId: row.session_id,
      filePath: row.file_path,
      pythonPath: row.python_path,
      kernelspecName: row.kernelspec_name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      metadata: safeJsonParse(row.metadata_json, {})
    }))
  }

  deleteSession(sessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId)
  }

  // --- Crash Recovery Snapshots (for unsaved changes) ---

  saveRecoverySnapshot(
    notebookId: string,
    filePath: string | null,
    name: string,
    payloadJson: string
  ): void {
    const now = new Date().toISOString()
    this.db
      .prepare(
        `
      INSERT INTO recovery_snapshots (notebook_id, file_path, name, payload_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(notebook_id) DO UPDATE SET
        file_path = excluded.file_path,
        name = excluded.name,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `
      )
      .run(notebookId, filePath, name, payloadJson, now)
  }

  listRecoverySnapshots(): RecoverySnapshotRecord[] {
    const rows = this.db
      .prepare(
        `
      SELECT notebook_id, file_path, name, payload_json, updated_at
      FROM recovery_snapshots
      ORDER BY updated_at DESC
    `
      )
      .all() as Array<{
      notebook_id: string
      file_path: string | null
      name: string
      payload_json: string
      updated_at: string
    }>
    return rows.map((r) => ({
      notebookId: r.notebook_id,
      filePath: r.file_path,
      name: r.name,
      payloadJson: r.payload_json,
      updatedAt: r.updated_at
    }))
  }

  clearRecoverySnapshot(notebookId: string): void {
    this.db.prepare('DELETE FROM recovery_snapshots WHERE notebook_id = ?').run(notebookId)
  }

  // --- Chats with agents ---

  listChats(notebookId: string): ChatInfo[] {
    this.ensureChats()
    return this.getDatabase()
      .prepare(
        `SELECT id, COALESCE(name, title) AS title, agent AS agentId, turns, updated_at AS updatedAt
         FROM agent_chats WHERE notebook_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 500`
      )
      .all(notebookId) as unknown as ChatInfo[]
  }

  getChat(chatId: string): string | null {
    this.ensureChats()
    const row = this.getDatabase().prepare('SELECT thread FROM agent_chats WHERE id = ?').get(chatId)
    return row ? (row as { thread: string }).thread : null
  }

  saveChat(c: ChatSave, at = new Date().toISOString()): void {
    this.ensureChats()
    this.getDatabase()
      .prepare(
        `INSERT INTO agent_chats (id, notebook_id, title, agent, turns, thread, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET title = excluded.title, agent = excluded.agent, turns = excluded.turns,
           thread = excluded.thread, updated_at = excluded.updated_at`
      )
      .run(c.chatId, c.notebookId, c.title, c.agentId, c.turns, c.thread, at)
  }

  renameChat(chatId: string, name: string): void {
    this.ensureChats()
    this.getDatabase().prepare('UPDATE agent_chats SET name = ? WHERE id = ?').run(name, chatId)
  }

  deleteChat(chatId: string): void {
    this.ensureChats()
    this.getDatabase().prepare('DELETE FROM agent_chats WHERE id = ?').run(chatId)
  }

  private hasTable(name: string): boolean {
    return this.getDatabase().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
  }

  /** Earlier versions kept one chat for a notebook. They are copied once, when this table is made. */
  private ensureChats(): void {
    const db = this.getDatabase()
    if (this.hasTable('agent_chats')) return
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(
        `CREATE TABLE agent_chats (id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL, title TEXT NOT NULL, name TEXT,
           agent TEXT NOT NULL, turns INTEGER NOT NULL, thread TEXT NOT NULL, updated_at TEXT NOT NULL);
         CREATE INDEX agent_chats_notebook ON agent_chats (notebook_id, updated_at)`
      )
      const old = this.hasTable('agent_threads') ? db.prepare('SELECT notebook_id, thread, updated_at FROM agent_threads').all() : []
      for (const row of old as Array<{ notebook_id: string; thread: string; updated_at: string }>) {
        const turns = safeJsonParse<Array<{ prompt: string; agentId: AgentId }>>(row.thread, [])
        if (!Array.isArray(turns) || !turns.length || !turns.every((t) => typeof t?.prompt === 'string' && typeof t.agentId === 'string')) continue
        this.saveChat(
          { chatId: randomUUID(), notebookId: row.notebook_id, title: titleOfChat(turns), agentId: turns.at(-1)!.agentId, turns: turns.length, thread: row.thread },
          row.updated_at
        )
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}
