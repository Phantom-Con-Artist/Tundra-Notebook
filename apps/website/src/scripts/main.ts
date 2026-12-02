import barba from '@barba/core'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import Lenis from 'lenis'
import { startHome } from './home'

gsap.registerPlugin(ScrollTrigger)
const still = matchMedia('(prefers-reduced-motion: reduce)')

// Only Chromium draws a displaced backdrop; Firefox accepts it and draws nothing
const brands = (navigator as { userAgentData?: { brands: Array<{ brand: string }> } }).userAgentData?.brands ?? []
if (brands.some((b) => b.brand === 'Chromium')) document.documentElement.classList.add('refracts')

/* ---------------------------------------------------------------- Scrolling with weight */
let lenis: Lenis | null = null
const tick = (t: number): void => lenis?.raf(t * 1000)
function scrolling(): void {
  if (still.matches || lenis) return
  lenis = new Lenis({ duration: 1.15, easing: (t) => Math.min(1, 1.001 - 2 ** (-10 * t)), smoothWheel: true, autoRaf: false })
  lenis.on('scroll', ScrollTrigger.update)
  gsap.ticker.add(tick)
  gsap.ticker.lagSmoothing(0)
}
still.addEventListener('change', () => location.reload())
const go = (target: HTMLElement | number, now = false): void => {
  if (target instanceof HTMLDetailsElement) target.open = true
  if (lenis) lenis.scrollTo(target, { immediate: now, force: true, })
  else if (typeof target === 'number') scrollTo(0, target)
  else target.scrollIntoView()
}
document.addEventListener('click', (e) => {
  const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[href*="#"]')
  if (!a || a.pathname !== location.pathname || e.ctrlKey || e.metaKey) return
  const el = document.getElementById(decodeURIComponent(a.hash.slice(1)))
  if (!el) return
  e.preventDefault()
  history.pushState(null, '', a.hash)
  el.tabIndex = -1
  el.focus({ preventScroll: true })
  go(el)
})
// A dialog holds the page still
document.addEventListener('tundra:hold', (e) => ((e as CustomEvent<boolean>).detail ? lenis?.stop() : lenis?.start()))

/* ---------------------------------------------------------------- What each page needs */
let context: gsap.Context | null = null
let leaveHome: (() => void) | null = null
let watch: IntersectionObserver | null = null

/** The bar is drawn for what lies under it. */
function followGround(root: HTMLElement): void {
  const bar = document.querySelector<HTMLElement>('.nav nav')!
  watch?.disconnect()
  watch = new IntersectionObserver((seen) => {
    for (const s of seen) if (s.isIntersecting) bar.dataset.over = (s.target as HTMLElement).dataset.ground!
  }, { rootMargin: '-44px 0px -100% 0px' })
  bar.dataset.over = root.dataset.ground ?? 'shade'
  root.querySelectorAll('[data-ground]').forEach((s) => watch!.observe(s))
}

function copying(root: HTMLElement): void {
  root.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) =>
    b.addEventListener('click', async () => {
      const label = b.querySelector('span') ?? b
      const before = label.textContent
      await navigator.clipboard.writeText(b.dataset.copy!).then(() => (label.textContent = 'Copied'), () => (label.textContent = 'Press Ctrl+C'))
      setTimeout(() => (label.textContent = before), 1800)
    })
  )
}

/** The film is heavy, so it is fetched when asked for. */
function films(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-film]').forEach((f) => {
    const video = f.querySelector('video')!
    f.querySelector('button')?.addEventListener('click', () => {
      f.dataset.on = ''
      video.controls = true
      void video.play()
      video.focus()
    })
  })
}

/** The list beside a document says where you are in it. */
function whereabouts(root: HTMLElement): void {
  const links = [...root.querySelectorAll<HTMLAnchorElement>('[data-toc] a')]
  if (!links.length) return
  for (const a of links) {
    const h = document.getElementById(a.hash.slice(1))
    if (!h) continue
    ScrollTrigger.create({
      trigger: h, start: 'top 160', endTrigger: root.querySelector('.prose'), end: 'bottom top',
      onToggle: (t) => {
        if (!t.isActive) return
        links.forEach((l) => l.removeAttribute('aria-current'))
        a.setAttribute('aria-current', 'true')
      },
      onLeaveBack: () => {
        const i = links.indexOf(a)
        a.removeAttribute('aria-current')
        if (i > 0) links[i - 1].setAttribute('aria-current', 'true')
      }
    })
  }
}

function enter(root: HTMLElement): void {
  const kind = root.dataset.barbaNamespace
  context = gsap.context(() => {
    if (!still.matches)
      root.querySelectorAll<HTMLElement>('[data-rise]').forEach((el) =>
        gsap.from(el, { y: 28, opacity: 0, duration: 0.9, ease: 'power3.out', scrollTrigger: { trigger: el, start: 'top 88%', once: true } })
      )
    whereabouts(root)
  }, root)
  if (kind === 'home') leaveHome = startHome(root, still.matches)
  copying(root)
  films(root)
  followGround(root)
  const here = location.pathname
  document.querySelectorAll<HTMLAnchorElement>('[data-nav]').forEach((a) => {
    if (here.startsWith(a.pathname)) a.setAttribute('aria-current', 'true')
    else a.removeAttribute('aria-current')
  })
  ScrollTrigger.refresh()
}
function leave(): void {
  leaveHome?.()
  leaveHome = null
  context?.revert()
  context = null
}

/* ---------------------------------------------------------------- From page to page */
const passage = document.querySelector<HTMLElement>('.passage')!
const arc = passage.querySelector('circle')!
const docs = (d: { current: { namespace?: string }; next: { namespace?: string } }): boolean => d.current.namespace === 'docs' && d.next.namespace === 'docs'

/** Barba swaps the container; what describes the page has to follow it. */
function describe(html: string): void {
  const next = new DOMParser().parseFromString(html, 'text/html')
  const mine = 'meta[name="description"], meta[name="robots"], meta[property^="og:"], link[rel="canonical"], script[type="application/ld+json"]'
  document.head.querySelectorAll(mine).forEach((n) => n.remove())
  next.head.querySelectorAll(mine).forEach((n) => document.head.append(document.importNode(n, true)))
  next.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]').forEach((l) => {
    if (![...document.styleSheets].some((s) => s.href === l.href)) document.head.append(document.importNode(l, true))
  })
  document.title = next.title
}

async function arrive(container: HTMLElement): Promise<void> {
  const to = location.hash ? document.getElementById(location.hash.slice(1)) : null
  go(0, true)
  lenis?.resize()
  enter(container)
  if (to) go(to, true)
  document.getElementById('page-said')!.textContent = document.title
  container.querySelector<HTMLElement>('#content')?.focus({ preventScroll: true })
}

scrolling()
enter(document.querySelector<HTMLElement>('[data-barba="container"]')!)
const first = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null
if (first) go(first, true)

if (!still.matches)
  barba.init({
    timeout: 8000,
    preventRunning: true,
    prevent: ({ el, href }) => el.hasAttribute('data-full') || /\.(xml|txt|json|png|mp4)$/.test(href),
    transitions: [
      {
        name: 'reading',
        custom: docs,
        leave: ({ current }) => { leave(); return gsap.to(current.container.querySelector('article'), { opacity: 0, duration: 0.14 }) },
        beforeEnter: ({ next }) => describe(next.html),
        enter: ({ current, next }) => { current.container.remove(); return gsap.from(next.container.querySelector('article'), { opacity: 0, y: 8, duration: 0.3, ease: 'power2.out' }) },
        after: ({ next }) => arrive(next.container)
      },
      {
        name: 'ring',
        leave: ({ current }) => {
          gsap.set(arc, { strokeDashoffset: 100 })
          return gsap.timeline()
            .to(current.container, { opacity: 0, y: -14, duration: 0.3, ease: 'power2.in' })
            .to(passage, { opacity: 1, duration: 0.12 }, 0.12)
            .to(arc, { strokeDashoffset: 24, duration: 0.42, ease: 'power2.out' }, 0.12)
            .add(leave)
        },
        beforeEnter: ({ next }) => describe(next.html),
        enter: ({ current, next }) => {
          current.container.remove()
          window.scrollTo(0, 0)
          gsap.set(next.container, { opacity: 0 })
          return gsap.timeline()
            .to(arc, { strokeDashoffset: 0, duration: 0.26, ease: 'power3.out' })
            .to(passage, { opacity: 0, duration: 0.22 })
            .to(next.container, { opacity: 1, duration: 0.45, ease: 'power2.out' }, '<')
        },
        after: ({ next }) => { gsap.set(next.container, { clearProps: 'all' }); return arrive(next.container) }
      }
    ]
  })
