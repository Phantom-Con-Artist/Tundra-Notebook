import type { APIRoute } from 'astro'
import { getCollection, render } from 'astro:content'
import { FAQ } from '@/data/faq'
import { to } from '@/lib/site'

const plain = (s: string): string => s.replace(/^import .*$/gm, '').replace(/```[\s\S]*?```/g, ' ').replace(/<[^>]+>/g, ' ').replace(/[#*_`[\]()|>]/g, ' ').replace(/\s+/g, ' ').trim()

export const GET: APIRoute = async () => {
  const docs = (await getCollection('docs')).sort((a, b) => a.data.order - b.data.order)
  const pages = await Promise.all(docs.map(async (d) => {
    const { headings } = await render(d)
    const href = to(`/docs/${d.id}/`)
    return [
      { title: d.data.title, href, group: d.data.group, description: d.data.description, text: plain(d.body ?? '').slice(0, 1600) },
      ...headings.filter((h) => h.depth === 2).map((h) => ({ title: h.text, href: `${href}#${h.slug}`, group: d.data.title, description: '', text: '' }))
    ]
  }))
  const asked = FAQ.flatMap((g) => g.items.map((f) => ({ title: f.q, href: to('/faq/'), group: 'Questions', description: '', text: f.a.join(' ') })))
  return new Response(JSON.stringify([...pages.flat(), ...asked.map((a) => ({ ...a, href: `${a.href}#${a.title.toLowerCase().replace(/[^a-z]+/g, '-')}` }))]), { headers: { 'content-type': 'application/json' } })
}
