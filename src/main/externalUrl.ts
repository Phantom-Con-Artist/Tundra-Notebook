const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/** Notebook content is untrusted: only hand web and mail links to the OS. */
export function isSafeExternalUrl(url: string): boolean {
  try {
    return SAFE_PROTOCOLS.has(new URL(url).protocol)
  } catch {
    return false
  }
}
