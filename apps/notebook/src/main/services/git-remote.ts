import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import { isAbsolute, join } from 'path'
import type { RemoteFacts } from '@shared/history'
import { GitError, safeEnv, type GitService } from './git-service'

interface Preferences {
  getPreference<T>(key: string, fallback: T): T
  setPreference(key: string, value: unknown): void
}

const TRUSTED = 'git.trusted'
const NETWORK_MS = 120_000

/**
 * Settings in a repository's own config that run a program, or send work or keys
 * somewhere. Ordinary git obeys them; a repository from anywhere may hold them.
 */
const RUNS = /^(core\.(sshcommand|askpass|fsmonitor|hookspath|gitproxy|editor|pager)|credential\..*helper|gpg\.(.*\.)?program|filter\..+\.(clean|smudge|process)|diff\..+\.(textconv|command)|merge\..+\.driver|remote\..+\.(url|pushurl|uploadpack|receivepack|proxy|vcs)|url\..+\.(insteadof|pushinsteadof)|include\.path|includeif\..+\.path|sequence\.editor|http\.(.*\.)?(proxy|sslcainfo|sslcert|sslkey|cookiefile)|protocol\..+\.allow|uploadpack\..+|receive\..+|transfer\..+|fetch\..+|push\..+)$/i

/** An address may carry a name and a password; neither is ever shown or kept. */
function withoutSecrets(value: string): string {
  return value.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, '$1')
}

/**
 * Push, fetch and pull run real git, which runs what the repository names: hooks,
 * credential helpers, ssh commands. So they run only in a repository the person
 * trusted, and only while it names exactly what it named when they did.
 */
export class GitRemote {
  constructor(
    private readonly g: GitService,
    private readonly prefs: Preferences
  ) {}

  async facts(file: string): Promise<RemoteFacts> {
    const { root } = await this.g.placeOrThrow(file)
    const { programs, fingerprint } = await this.programs(root)
    const stored = this.trusted()[root]
    const branch = (await this.g.git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim()
    const remotes = (await this.g.git(root, ['remote'])).split('\n').filter(Boolean)
    let upstream: string | null = null
    let remote: string | null = null
    let ahead = 0
    let behind = 0
    if (branch) {
      const [short, name] = (await this.g.git(root, ['for-each-ref', '--format=%(upstream:short)%00%(upstream:remotename)', `refs/heads/${branch}`])).trim().split('\0')
      if (short) {
        upstream = short
        remote = name || null
        // Against what was last fetched: counting here asks nobody
        const counts = await this.g.git(root, ['rev-list', '--left-right', '--count', `HEAD...refs/remotes/${short}`]).catch(() => '')
        const m = /^(\d+)\s+(\d+)/.exec(counts.trim())
        if (m) [ahead, behind] = [Number(m[1]), Number(m[2])]
      }
    }
    return {
      branch: branch || null,
      remotes,
      remote: remote ?? (remotes.length === 1 ? remotes[0] : null),
      upstream,
      ahead,
      behind,
      trust: stored === undefined ? 'unknown' : stored === fingerprint ? 'trusted' : 'changed',
      programs,
      fingerprint
    }
  }

  /** The person says yes to what they were shown, not to whatever is there by now. */
  async trust(file: string, fingerprint: string): Promise<void> {
    const { root } = await this.g.placeOrThrow(file)
    if ((await this.programs(root)).fingerprint !== fingerprint) throw new Error('What this repository runs has changed since it was shown. Look at it again.')
    this.prefs.setPreference(TRUSTED, { ...this.trusted(), [root]: fingerprint })
  }

  async forget(file: string): Promise<void> {
    const { root } = await this.g.placeOrThrow(file)
    const all = { ...this.trusted() }
    delete all[root]
    this.prefs.setPreference(TRUSTED, all)
  }

  async fetch(file: string): Promise<RemoteFacts> {
    const { root } = await this.g.placeOrThrow(file)
    const f = await this.checked(file)
    if (!f.remote) throw new Error(f.remotes.length ? 'This branch follows no remote branch, and there are several remotes. Choose one in a terminal.' : 'This repository has no remote. Add one in a terminal: git remote add origin <address>')
    await this.real(root, ['fetch', '--prune', '--quiet', '--', f.remote])
    return this.facts(file)
  }

  async push(file: string): Promise<void> {
    const { root } = await this.g.placeOrThrow(file)
    const f = await this.checked(file)
    const blocked = await this.g.busy(root)
    if (blocked) throw new Error(`${blocked} Finish it before pushing.`)
    if (!f.branch) throw new Error('No branch is checked out here, so there is nothing to push.')
    if (!f.remotes.length) throw new Error('This repository has no remote. Add one in a terminal: git remote add origin <address>')
    if (f.upstream && f.remote) {
      const target = (await this.g.git(root, ['for-each-ref', '--format=%(upstream:remoteref)', `refs/heads/${f.branch}`])).trim()
      await this.real(root, ['push', '--porcelain', '--', f.remote, `refs/heads/${f.branch}:${target}`])
      return
    }
    if (f.remotes.length > 1) throw new Error('This branch follows no remote branch, and there are several remotes. Push it once in a terminal to choose.')
    await this.real(root, ['push', '--porcelain', '--set-upstream', '--', f.remotes[0], `refs/heads/${f.branch}:refs/heads/${f.branch}`])
  }

  private async checked(file: string): Promise<RemoteFacts> {
    const f = await this.facts(file)
    if (f.trust === 'unknown') throw new Error('Trust this repository first: pushing and pulling run what it names.')
    if (f.trust === 'changed') throw new Error('What this repository runs has changed since you trusted it. Look at it again in the Git panel.')
    return f
  }

  private trusted(): Record<string, string> {
    const v = this.prefs.getPreference<unknown>(TRUSTED, {})
    return v && typeof v === 'object' ? (v as Record<string, string>) : {}
  }

  /** What real git would run or send here, as the person is shown it, and a fingerprint of all of it. */
  private async programs(root: string): Promise<{ programs: string[]; fingerprint: string }> {
    const hash = createHash('sha256')
    const programs: string[] = []
    const config = await this.g.git(root, ['config', '--local', '--includes', '--list', '-z'], { also: [1] })
    let hooksPath: string | null = null
    for (const entry of config.split('\0').filter(Boolean)) {
      const at = entry.indexOf('\n')
      const key = at < 0 ? entry : entry.slice(0, at)
      const value = at < 0 ? '' : entry.slice(at + 1)
      if (!RUNS.test(key)) continue
      hash.update(`${key}\0${value}\0`)
      programs.push(`${key} = ${withoutSecrets(value)}`)
      if (key.toLowerCase() === 'core.hookspath') hooksPath = value
    }
    const gitDir = (await this.g.git(root, ['rev-parse', '--absolute-git-dir'])).trim()
    const hooks = hooksPath ? (isAbsolute(hooksPath) ? hooksPath : join(root, hooksPath)) : join(gitDir, 'hooks')
    for (const name of (await fs.readdir(hooks).catch(() => [] as string[])).sort()) {
      if (name.endsWith('.sample')) continue
      const path = join(hooks, name)
      const stat = await fs.stat(path).catch(() => null)
      // Git runs only files it may execute
      if (!stat?.isFile() || !(stat.mode & 0o111)) continue
      hash.update(`hook\0${name}\0`).update(await fs.readFile(path))
      programs.push(`hook: ${name}`)
    }
    return { programs, fingerprint: hash.digest('hex') }
  }

  /** Git as the person would run it, without a terminal to ask in. */
  private real(root: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        args,
        { cwd: root, timeout: NETWORK_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...safeEnv(), SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' } },
        (err, stdout, stderr) => {
          if (!err) return resolve(stdout)
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new GitError('Git was not found.', true))
          if (err.killed) return reject(new GitError('The remote did not answer within two minutes.'))
          reject(new GitError(explainRemote(`${stderr}\n${stdout}`)))
        }
      )
      child.stdin?.end()
    })
  }
}

function explainRemote(said: string): string {
  const text = withoutSecrets(said.replace(/(https?:\/\/)[^/@\s]*@/gi, '$1')).trim()
  if (/\[rejected\].*(fetch first|non-fast-forward)|Updates were rejected/i.test(text)) return 'The remote has commits this branch does not. Pull first, then push.'
  if (/Authentication failed|could not read Username|Permission denied \(publickey|terminal prompts disabled/i.test(text)) {
    return 'Git could not sign in to the remote. Set up a credential helper or an ssh key in a terminal, then try again.'
  }
  if (/pre-push hook|hook declined/i.test(text) || /^error: failed to push/m.test(text)) return text.replace(/^(fatal|error): /gm, '').trim()
  if (/Could not resolve host|unable to access|Connection (refused|timed out)/i.test(text)) return 'The remote could not be reached.'
  return text.replace(/^(fatal|error): /gm, '').trim() || 'Git failed.'
}
