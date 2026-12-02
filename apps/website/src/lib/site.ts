export const NAME = 'Tundra'
export const REPO = 'https://github.com/Phantom-Con-Artist/Tundra-Notebook'
export const TAGLINE = 'The honest notebook.'
export const VALUE = 'Tundra is a desktop notebook for Python. It keeps the exact code behind every run, so it can tell you when the result on screen no longer matches the code above it.'

/** A path inside the site, wherever it is served. */
export const to = (path = '/'): string => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/${path.replace(/^\//, '')}`

export const NAV = [
  { href: '/docs/', label: 'Docs' },
  { href: '/faq/', label: 'Questions' },
  { href: '/about/', label: 'About' }
]
