import { promises as fs, type Dirent } from 'fs'
import { dirname, isAbsolute, join, relative, resolve } from 'path'

const OUTSIDE = 'This repository claims a folder outside its own, so Tundra does not use it.'

const inside = (folder: string, path: string): boolean => {
  const rel = relative(folder, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * A folder someone sent can name any repository on this machine as its own, and git would
 * write there. It is believed only where the two agree: a git folder of its own, a worktree
 * or submodule whose git folder names this folder back, or one kept apart inside it.
 */
export async function assertOwn(root: string, gitDir: string, common: string, claimed: boolean): Promise<void> {
  const link = join(root, '.git')
  const stat = await fs.lstat(link).catch(() => null)
  const own = stat?.isDirectory()
    ? gitDir === link && common === link
    : Boolean(stat?.isFile()) && (await namedBack(root, link, gitDir, common, claimed))
  if (!own) throw new Error(OUTSIDE)
  await assertNoLinks(gitDir)
  if (common !== gitDir) await assertNoLinks(common)
}

async function namedBack(root: string, link: string, gitDir: string, common: string, claimed: boolean): Promise<boolean> {
  const named = /^gitdir: (.+)$/m.exec(await fs.readFile(link, 'utf8'))?.[1].trim()
  // Found through this file, and not through one further up
  if (!named || (await fs.realpath(resolve(root, named)).catch(() => '')) !== gitDir) return false
  // The folder git says is the working one came from the git folder's own settings, as in a submodule
  if (gitDir === common) return claimed || inside(root, gitDir)
  if (dirname(gitDir) !== join(common, 'worktrees')) return false
  const back = (await fs.readFile(join(gitDir, 'gitdir'), 'utf8').catch(() => '')).trim()
  return back !== '' && (await fs.realpath(resolve(gitDir, back)).catch(() => '')) === link
}

/** What git writes in a git folder must really be there. Hooks are never run, so they may be anywhere. */
async function assertNoLinks(gitDir: string): Promise<void> {
  const entries = async (dir: string): Promise<Dirent[]> => fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const check = async (dir: string, deep: boolean): Promise<void> => {
    for (const e of await entries(dir)) {
      if (e.isSymbolicLink()) throw new Error(OUTSIDE)
      if (deep && e.isDirectory()) await check(join(dir, e.name), true)
    }
  }
  for (const e of await entries(gitDir)) {
    if (e.name === 'hooks') continue
    if (e.isSymbolicLink()) throw new Error(OUTSIDE)
    if (!e.isDirectory()) continue
    if (['refs', 'logs', 'reftable'].includes(e.name)) await check(join(gitDir, e.name), true)
    else if (e.name === 'objects' || e.name === 'info') await check(join(gitDir, e.name), false)
  }
}
