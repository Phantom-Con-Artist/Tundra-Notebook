/** A Jupyter server to run on. The address may hold a key, so it never leaves memory. */
export interface RemoteServer {
  url: string
  token: string | null
  /** What people call it: Kaggle, or the host. */
  label: string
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
