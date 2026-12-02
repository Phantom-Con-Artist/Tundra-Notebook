import { defineConfig } from 'astro/config'
import mdx from '@astrojs/mdx'
import react from '@astrojs/react'
import sitemap from '@astrojs/sitemap'
import tailwindcss from '@tailwindcss/vite'

// Where it is served: SITE_URL and BASE_PATH change it without touching a page
const site = process.env.SITE_URL ?? 'https://phantom-con-artist.github.io'
const base = process.env.BASE_PATH ?? '/Tundra-Notebook'

export default defineConfig({
  site,
  base,
  trailingSlash: 'always',
  integrations: [mdx(), react(), sitemap({ filter: (page) => !page.includes('/404') })],
  markdown: { shikiConfig: { themes: { light: 'github-light', dark: 'github-dark-dimmed' }, defaultColor: false } },
  build: { inlineStylesheets: 'never' },
  vite: { plugins: [tailwindcss()] }
})
