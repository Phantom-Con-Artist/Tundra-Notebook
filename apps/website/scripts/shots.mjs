// Pictures of the real app for the site. Run through shots.sh, which gives it a home of its own.
import { _electron } from 'playwright'
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const ROOT = path.resolve(import.meta.dirname, '../../notebook')
const OUT = process.env.SHOTS_OUT
const H = process.env.HOME, V = H + '/Research'
const app = await _electron.launch({ args: ['--ozone-platform=headless', '--no-sandbox', '--force-device-scale-factor=2', ROOT], cwd: ROOT, env: { ...process.env } })
const page = await app.firstWindow()
await page.waitForSelector('.app')
await app.evaluate(({ BrowserWindow, dialog }, v) => { BrowserWindow.getAllWindows()[0].setSize(1440, 900); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [v] }) }, V)
const theme = (t) => page.evaluate((t) => { document.documentElement.dataset.theme = t; window.dispatchEvent(new Event('tundra-theme')) }, t)
const both = async (name) => { for (const t of ['light', 'dark']) { await theme(t); await wait(600); await page.screenshot({ path: `${OUT}/${name}-${t}.png` }) } }
for (let i = 0; i < 120; i++) { if ((await page.locator('.status-system').textContent().catch(() => '')).includes('Python is ready')) break; await wait(500) }
await page.evaluate(() => window.tundra.chooseVault()); await page.evaluate(() => window.dispatchEvent(new Event('tundra-vault'))); await wait(2500)
await both('vault')
// Frames of the app at work, in the dark, for the film
fs.mkdirSync(OUT + '/film', { recursive: true })
let n = 0
const frame = async (name) => page.screenshot({ path: `${OUT}/film/${String(n++).padStart(3, '0')}-${name}.png` })
const roll = async (name, ms, every = 250) => { for (const end = Date.now() + ms; Date.now() < end; await wait(every)) await frame(name) }
await theme('dark'); await wait(600); await frame('vault')
const command = async (c) => { await page.keyboard.press('Control+p'); await wait(300); await page.keyboard.type('>' + c); await wait(400); await page.keyboard.press('Enter') }
await page.evaluate(() => [...document.querySelectorAll('button.primary')].find((b) => b.textContent === 'Open').click()); await wait(3000)
await theme('dark'); await wait(500); await frame('open'); await command('Run all'); await roll('run', 9000, 120); await wait(6000)
const top = (n) => page.evaluate((n) => { const e = document.querySelectorAll('.cell')[n]; e.scrollIntoView({ block: 'start' }) }, n)
await both('fresh')
// A first version, so that Git has something to compare with
await page.locator('.status-docks button', { hasText: 'Git' }).click(); await wait(2500)
await page.locator('.dock-left input').first().fill('Threshold at 0.50'); await page.locator('.dock-left button', { hasText: 'Commit' }).first().click(); await wait(3000)
await page.locator('.status-docks button', { hasText: 'Git' }).click(); await wait(500)
// The threshold is changed and not run
const ed = page.locator('.cell', { hasText: 'flagged = risk >= threshold' }).locator('.cm-content').first()
await ed.scrollIntoViewIfNeeded(); await ed.click(); await page.keyboard.press('Control+Home'); await page.keyboard.press('End'); await page.keyboard.press('Escape'); await theme('dark'); await top(5); await wait(900); await frame('before')
await ed.click(); await page.keyboard.press('Control+Home'); await page.keyboard.press('End'); await wait(300); await frame('type')
for (const k of ['Backspace', 'Backspace', '2', '5']) { await page.keyboard.press(k); await wait(90); await frame('type') }
await roll('turn', 1800, 60); await page.keyboard.press('Escape'); await wait(2000); await frame('stale')
await top(5); await wait(600); await both('stale')
if (process.env.STALE_ONLY) { await app.close(); process.exit() }
// The film goes on: what is stale is run, and the ring closes
await theme('dark'); await wait(400); await page.keyboard.press('Control+Shift+Enter'); await roll('close', 5000, 80); await wait(2500); await frame('closed')
await page.evaluate(() => [...document.querySelectorAll('.cell')].at(-1).scrollIntoView({ block: 'center' })); await wait(900); await frame('result')
// Back to stale for the pictures
await ed.scrollIntoViewIfNeeded(); await ed.click(); await page.keyboard.press('Control+Home'); await page.keyboard.press('End'); await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace'); await page.keyboard.type('30'); await wait(400); await page.keyboard.press('Escape'); await wait(2500); await top(5); await wait(500)
for (const [panel, name] of [['Flow', 'flow'], ['History', 'history'], ['Variables', 'variables']]) {
  await page.locator('.status-docks button', { hasText: panel }).click(); await wait(2500)
  if (name === 'variables') { await page.locator('.var-row, .var-list li').filter({ hasText: 'X_train' }).first().click().catch(() => {}); await wait(1500) }
  await both(name)
}
await page.locator('.status-docks button', { hasText: 'Variables' }).click(); await wait(400)
await page.locator('.status-docks button', { hasText: 'Git' }).click(); await wait(2500); await both('git')
await page.locator('.status-docks button', { hasText: 'Git' }).click(); await wait(400)
await page.keyboard.press('Control+`'); await wait(5000); await both('agents-start')
if (process.env.AGENT) {
  await page.locator('.composer-bar .chip').first().click(); await wait(300); await page.locator('.menu-item', { hasText: 'Antigravity' }).click(); await wait(400)
  await page.locator('.composer textarea').fill('Run what is out of date, then add one cell at the end that prints recall at this threshold. Keep it short.'); await page.keyboard.press('Enter'); await wait(9000)
  await both('agents-working'); await theme('dark'); await roll('agent', 4000, 700)
  for (let i = 0; i < 180; i++) { await wait(1000); if (i % 2 === 0) await frame('agent'); if (!(await page.locator('.composer .danger').count())) break }
  await wait(2500); await page.evaluate(() => [...document.querySelectorAll('.cell')].at(-1).scrollIntoView({ block: 'center' })); await wait(800); await both('agents')
}
console.log(await page.locator('.truth').textContent(), fs.readdirSync(OUT).join(' ')); await app.close()
