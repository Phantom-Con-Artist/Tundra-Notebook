import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { Ice } from './ice'

/** The ring bends the headline, travels down, and becomes the run ring of a cell. */
export function startHome(root: HTMLElement, still: boolean): () => void {
  const canvas = root.querySelector<HTMLCanvasElement>('[data-ice]')!
  const ice = Ice.make(canvas)
  root.classList.toggle('no-ice', !ice)
  const lines = [...root.querySelectorAll<HTMLElement>('[data-line]')]
  const hero = root.querySelector<HTMLElement>('[data-hero]')!
  const stage = root.querySelector<HTMLElement>('[data-stage]')!
  const target = root.querySelector<HTMLElement>('[data-target]')!
  const ring = ice?.ring
  let gone = false

  /** Where the ring stands at the top, and where it lands. */
  const big = () => {
    const words = lines[0].parentElement!.getBoundingClientRect()
    const r = Math.min(innerWidth * 0.405, innerHeight * 0.222, 320)
    return { x: innerWidth / 2, y: words.top + scrollY + words.height * 0.6, r, t: r * 0.105 }
  }
  const small = () => {
    const b = target.getBoundingClientRect()
    const s = stage.getBoundingClientRect()
    return { x: b.left + b.width / 2, y: b.top - s.top + b.height / 2, r: Math.max(1, b.width * 0.37), t: Math.max(1, b.width * 0.085) }
  }
  // 0: in the headline, 1: in the cell's margin
  const way = { p: 0 }
  let from = { x: 0, y: 0, r: 1, t: 1 }
  let to = { x: 0, y: 0, r: 1, t: 1 }
  const measure = (): void => {
    ice?.resize()
    from = big()
    to = small()
    ice?.paint(lines)
  }
  const place = (): void => {
    if (!ring) return
    const p = gsap.parseEase('power2.inOut')(way.p)
    const mix = (a: number, b: number): number => a + (b - a) * p
    ring.r = Math.exp(mix(Math.log(from.r), Math.log(to.r)))
    ring.t = Math.exp(mix(Math.log(from.t), Math.log(to.t)))
    ring.x = mix(from.x, to.x)
    // At the top it moves with the page; in the stage it stays with the stage
    ring.y = mix(from.y - scrollY, stage.getBoundingClientRect().top + to.y)
  }

  if (still) {
    measure()
    if (ring) { ring.alpha = 1; ring.gap = 0; place(); ice!.draw(3) }
    const again = (): void => { measure(); place(); ice?.draw(3) }
    const onScroll = (): void => { place(); ice?.draw(3) }
    addEventListener('resize', again)
    addEventListener('scroll', onScroll, { passive: true })
    return () => { removeEventListener('resize', again); removeEventListener('scroll', onScroll); ice?.end() }
  }

  root.classList.add('moving')
  const tilt = { x: 0, y: 0 }
  const lean = (e: PointerEvent): void => {
    tilt.x = (e.clientX / innerWidth - 0.5) * 0.9
    tilt.y = (e.clientY / innerHeight - 0.5) * 0.9
  }
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) addEventListener('pointermove', lean, { passive: true })

  const cell = stage.querySelector<HTMLElement>('[data-cell]')!
  const value = stage.querySelector<HTMLElement>('[data-value]')!
  const ran = stage.querySelector<HTMLElement>('[data-ran]')!
  const out = stage.querySelector<HTMLElement>('[data-out]')!
  const why = stage.querySelector<HTMLElement>('[data-why]')!
  const says = [...stage.querySelectorAll<HTMLElement>('[data-say]')]
  const count = stage.querySelector<HTMLElement>('[data-count]')!
  const OLD = out.dataset.old!, NEW = out.dataset.new!
  let step = -1
  let landed = false
  const show = (n: number): void => {
    if (n === step) return
    step = n
    const typed = ['0.50', '0.50', '0.', '0.2', '0.25', '0.25', '0.25'][n]
    value.textContent = typed
    const stale = n >= 2 && n <= 5
    cell.dataset.state = stale ? 'stale' : 'fresh'
    ran.style.opacity = stale ? '1' : '0'
    why.style.opacity = stale ? '1' : '0'
    out.textContent = n === 6 ? NEW : OLD
    count.textContent = n === 6 ? '4' : '3'
    const said = n <= 1 ? 0 : n <= 5 ? 1 : 2
    says.forEach((s, i) => s.classList.toggle('on', i === said))
    if (ring) gsap.to(ring, { gap: stale ? 0.62 : 0, old: stale ? 1 : 0, duration: stale ? 0.7 : 0.45, ease: stale ? 'elastic.out(1, 0.7)' : 'power3.out', overwrite: 'auto' })
  }

  const ctx = gsap.context(() => {
    gsap.from(lines, { yPercent: 18, opacity: 0, duration: 1.2, stagger: 0.09, ease: 'expo.out', onComplete: () => { if (!gone) ice?.paint(lines) } })
    gsap.from('[data-after]', { y: 18, opacity: 0, duration: 1, delay: 0.5, stagger: 0.09, ease: 'power3.out' })
    if (ring) {
      gsap.set(ring, { gap: 2.7, alpha: 0 })
      gsap.to(ring, { alpha: 1, duration: 0.8, delay: 0.35 })
      gsap.to(ring, { gap: 0, duration: 2, delay: 0.45, ease: 'power3.inOut' })
    }
    ScrollTrigger.create({ trigger: stage, start: 'top bottom', end: 'top top', scrub: 0.6, animation: gsap.to(way, { p: 1, ease: 'none' }) })
    ScrollTrigger.create({
      trigger: stage, start: 'top top', end: '+=260%', pin: true, anticipatePin: 1,
      onUpdate: (t) => show(Math.min(6, Math.floor(t.progress * 7.4))),
      onRefresh: measure
    })
  }, root)
  show(0)

  const frame = (time: number): void => {
    if (gone || !ring || !ice) return
    ring.tiltX += (tilt.x - ring.tiltX) * 0.05
    ring.tiltY += (tilt.y - ring.tiltY) * 0.05
    place()
    // The words of the stage wait until the ring is in its place
    if (landed !== way.p > 0.94) {
      landed = way.p > 0.94
      stage.classList.toggle('landed', landed)
    }
    ice.draw(time)
  }
  const ready = (): void => { if (gone) return; measure(); ScrollTrigger.refresh() }
  measure()
  void document.fonts.ready.then(ready)
  addEventListener('resize', measure)
  gsap.ticker.add(frame)
  void hero
  return () => {
    gone = true
    gsap.ticker.remove(frame)
    removeEventListener('pointermove', lean)
    removeEventListener('resize', measure)
    ctx.revert()
    ice?.end()
  }
}
