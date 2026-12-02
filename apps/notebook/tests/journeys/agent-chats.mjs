// Chats with agents: kept, continued, named, deleted, and there again after a restart
import fs from 'fs'
import { home, launch, wait, STUB } from './app.mjs'
const H = home()
const ok = (n, c, x = '') => console.log(c ? 'PASS' : 'FAIL', n, c ? '' : x)
const opened = async () => {
  const o = await launch(H, { PATH: STUB + ':' + process.env.PATH })
  await o.theme('light'); await o.size(1440, 920); await wait(2500)
  await o.page.keyboard.press('Enter'); await wait(2500)
  await o.page.keyboard.press('Control+`'); await wait(3500)
  return o
}
let { app, page, errors, shot, size, theme } = await opened()
const idle = async () => { for (let i = 0; i < 90; i++) { await wait(300); if (!(await page.locator('.composer .danger').count())) return } }
const say = async (t) => { await page.fill('.composer textarea', t); await page.keyboard.press('Enter'); await wait(600); await idle(); await wait(400) }
const names = () => page.locator('.chats .chat-row-main .grow').allTextContents()
const asks = () => page.locator('.turn-ask').allTextContents()
const pick = async (row, what) => { await page.locator('.chats .chat-row', { hasText: row }).locator('.icon').click(); await wait(300); await page.locator('.menu-item', { hasText: what }).click(); await wait(500) }
const chats = async () => { await page.locator('.chat-bar .chip', { hasText: 'Chats' }).click(); await wait(400) }
try {
ok('no bar before the first chat', !(await page.locator('.chat-bar').count()))
await say('read only please, first chat')
ok('named by what was asked', (await page.textContent('.chat-name')).includes('first chat'), await page.textContent('.chat-name'))
await page.locator('.chat-bar .chip', { hasText: 'New chat' }).click(); await wait(500)
ok('start offers to continue', (await page.locator('.chat-continue .grow').allTextContents()).join().includes('first chat')); await shot('c1-continue')
await say('read only please, second chat')
await chats(); await shot('c2-list')
ok('both are kept, newest first', (await names()).join('|') === 'read only please, second chat|read only please, first chat', await names())
await page.locator('.chats .chat-row-main', { hasText: 'first' }).click(); await wait(600)
ok('the first is open', (await asks()).join() === 'read only please, first chat', await asks())
await say('read only please, go on')
ok('continued with its history', JSON.parse(fs.readFileSync(H + '/stub-log.json')).prompt.includes('Person: read only please, first chat'))
await page.fill('.composer textarea', 'HANG'); await page.keyboard.press('Enter'); await wait(1500)
ok('new chat waits for the agent', await page.locator('.chat-bar .chip', { hasText: 'New chat' }).isDisabled())
await chats(); ok('others wait too', await page.locator('.chats .chat-row-main', { hasText: 'second' }).isDisabled()); await shot('c3-locked')
await page.locator('.composer .danger').click(); await wait(3500)
await pick('first', 'Rename'); await page.locator('.dialog input').fill('Latency work'); await page.keyboard.press('Enter'); await wait(600)
ok('renamed', (await names()).includes('Latency work'), await names())
await pick('second', 'Delete'); await shot('c4-delete'); await page.locator('.dialog button', { hasText: 'Delete' }).click(); await wait(700)
ok('deleted', (await names()).join() === 'Latency work', await names())
await page.keyboard.press('Escape'); await app.close(); await wait(800)
;({ app, page, errors, shot, size, theme } = await opened())
ok('there again after a restart', (await page.textContent('.chat-name')) === 'Latency work' && (await asks()).length === 3, [await page.textContent('.chat-name'), await asks()])
for (const w of [1440, 1000]) {
  await size(w, 920); await wait(500)
  const b = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const c = r('.composer'), s = r('.composer-bar > .button'); return { right: c.right - s.right, bottom: c.bottom - s.bottom, over: document.querySelector('.composer-bar').scrollWidth > document.querySelector('.composer-bar').clientWidth + 1 } })
  ok('send keeps its corner at ' + w, b.right < 14 && b.bottom < 14 && !b.over, JSON.stringify(b)); await shot('c5-' + w)
}
await size(1000, 920); await wait(400)
for (const w of [1000, 800]) { await size(w, 920); await wait(500); const o = await page.evaluate(() => { const h = document.querySelector('.dock-right .dock-head'); return [document.documentElement.scrollWidth - innerWidth, h.scrollWidth - h.clientWidth] }); ok('nothing hangs over at ' + w, o.every((n) => n <= 0), o) }
await size(1440, 920); await wait(400)
const box = page.locator('.composer textarea'); const n = await page.locator('.turn').count()
await box.fill(''); await box.pressSequentially('one'); await page.keyboard.press('Control+Enter'); await box.pressSequentially('two'); await page.keyboard.press('Shift+Enter'); await box.pressSequentially('three')
ok('Ctrl+Enter breaks the line and sends nothing', (await box.inputValue()) === 'one\ntwo\nthree' && (await page.locator('.turn').count()) === n, await box.inputValue()); await shot('c7-lines')
ok('and runs no cell', (await page.locator('.truth').textContent()).includes('5 not run'), await page.locator('.truth').textContent())
await box.fill('read only please, lines'); await page.keyboard.press('Enter'); await wait(1500); ok('Enter sends', (await page.locator('.turn').count()) === n + 1)
// The stand-in hangs on a word of this chat's history
await page.locator('.composer .danger').click(); await wait(3500)
await chats(); await theme('dark'); await wait(400); await shot('c6-dark')
await pick('Latency', 'Delete'); await page.locator('.dialog button', { hasText: 'Delete' }).click(); await wait(700)
ok('the last one gone, a fresh start', (await page.locator('.chats .chat-row').count()) === 0)
} catch (e) { console.log('FAIL', String(e).slice(0, 500)); await shot('c-fail') }
console.log('errors', errors); await app.close()
