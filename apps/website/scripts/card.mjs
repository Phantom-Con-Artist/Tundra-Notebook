// The picture shown when a link is shared: the opening itself. Usage: npm run preview, then node scripts/card.mjs <address>
import { chromium } from 'playwright'
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const p = await b.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: 'reduce' })
await p.goto(process.argv[2])
await p.addStyleTag({ content: '.nav, [data-after] { display: none !important } [data-hero] { min-height: 630px !important; padding: 0 !important } [data-hero] .wrap > div { display: none !important } [data-hero] h1 { font-size: 158px !important } [data-stage] { display: none !important }' })
await p.waitForTimeout(1500)
await p.evaluate(() => dispatchEvent(new Event('resize')))
await p.waitForTimeout(1200)
await p.screenshot({ path: new URL('../public/og.png', import.meta.url).pathname })
await b.close()
