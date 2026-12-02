/** A Jupyter server to run on. The address may hold a key, so it never leaves memory. */
export interface RemoteServer {
  url: string
  token: string | null
  /** What people call it: Kaggle, or the host. */
  label: string
  /** The id of a kernel that already runs there, to join instead of starting one. */
  join?: string
}

/** A kernel that already runs on a server. */
export interface ServerKernel {
  id: string
  /** The notebook it belongs to there, if any. */
  notebook: string | null
  state: string | null
  connections: number | null
  lastActivity: string | null
}

/** How a kernel there is named to the person. */
export function kernelName(k: ServerKernel, label: string): string {
  if (k.notebook === '__notebook_source__.ipynb') return `your ${label} notebook's kernel`
  // A name chosen there may be of any length; a button has room for some of it
  if (k.notebook) return `the kernel of ${k.notebook.length > 40 ? `${k.notebook.slice(0, 39)}…` : k.notebook}`
  return 'a kernel started there'
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]'])

/** What was pasted, or why it cannot be used. */
export function parseServer(text: string): RemoteServer | { problem: string } {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return { problem: 'That is not a web address. Copy the whole link, from https to the end.' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { problem: 'The address must start with https.' }
  if (url.protocol === 'http:' && !LOCAL.has(url.hostname)) return { problem: 'That address is not encrypted, so others could read your code and take over the kernel. Use one that starts with https.' }
  if (url.username || url.password) return { problem: 'Addresses with a user name and password are not supported. Use a token.' }
  if (/(^|\.)colab\.(research\.google\.com|google\.com)$/.test(url.hostname)) return { problem: 'Colab pages are not Jupyter servers, so Tundra cannot connect to them.' }
  if (/^(www\.)?kaggle\.com$/.test(url.hostname)) return { problem: 'That is the Kaggle page. In the notebook there, choose Run, Kaggle Jupyter Server, and copy the VS Code compatible URL.' }
  const token = url.searchParams.get('token')
  const path = url.pathname.replace(/^((?:\/user\/[^/]+)?.*?)\/(lab|tree|notebooks|retro)(\/.*)?$/, '$1').replace(/\/+$/, '')
  const label = /(^|\.)kaggle\.(net|com)$/.test(url.hostname) ? 'Kaggle' : url.host
  return { url: `${url.origin}${path}`, token: token || null, label }
}

/** A file's size, in the unit that suits it. */
export function fileSize(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return i === 0 ? `${n} B` : `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

/** One folder on the other machine, as its kernel sees it. */
export interface RemoteFolder {
  path: string
  /** The kernel's own folder, where relative paths in cells start. */
  home: string
  parent?: string | null
  entries?: Array<{ name: string; dir: boolean; size: number | null; modified: number }>
  /** Entries past the first 500. */
  more?: number
  problem?: string
}
