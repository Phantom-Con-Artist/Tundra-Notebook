import type { APIRoute } from 'astro'
import { to } from '@/lib/site'
export const GET: APIRoute = ({ site }) => new Response(`User-agent: *\nAllow: /\nSitemap: ${new URL(to('/sitemap-index.xml'), site).href}\n`)
