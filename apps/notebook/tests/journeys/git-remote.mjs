// Push, pull and trust in the real app, against a repository on this disk; and the notice when a terminal changes the file.
import {home,launch,wait,S} from './app.mjs'
import fs from 'fs'
import {execFileSync} from 'child_process'
const H=home(); fs.writeFileSync(H+'/.gitconfig','[user]\n name = Test\n email = t@example.com\n[init]\n defaultBranch = main\n')
const T=H+'/Tundra', F=T+'/latency.nb.py', BARE=H+'/shared.git', OTHER=H+'/other'
const git=(cwd,...a)=>execFileSync('git',a,{cwd,env:{...process.env,HOME:H},encoding:'utf8'}).trim()
const {app,page,errors,size,shot,theme}=await launch(H)
const ok=(n,c,x='')=>console.log(c?'PASS':'FAIL',n,c?'':x)
const B=(t,o={})=>page.locator('button',{hasText:t,...o})
const dock=()=>page.textContent('.dock-left')
await theme('light'); await size(1500,940); await wait(2500); await page.keyboard.press('Enter'); await wait(2500)
for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
await page.locator('.status-docks button',{hasText:'Git'}).click(); await wait(1200)
await B('Create repository').click(); await wait(1500); await B(/^Commit$/).click(); await wait(2500)
ok('no remote is said plainly',/No remote/.test(await dock()),await dock())
git(H,'init','--bare','--quiet',BARE); git(T,'remote','add','origin',BARE)
const hook=T+'/.git/hooks'; fs.mkdirSync(hook,{recursive:true}); fs.writeFileSync(hook+'/pre-push','#!/bin/sh\necho ran > "$HOME/hook-ran"\n'); fs.chmodSync(hook+'/pre-push',0o755)
await page.evaluate(()=>window.dispatchEvent(new Event('focus'))); await wait(1500)
ok('asks for trust, showing what would run',/Trust this repository/.test(await dock())&&/hook: pre-push/.test(await dock())&&/remote\.origin\.url/.test(await dock()),await dock())
await shot('r1-trust')
await B('Trust this repository').click(); await wait(1500)
ok('trusted',await B(/^Push$/).count()===1,await dock())
await B(/^Push$/).click(); await wait(3000)
ok('pushed, with its hook',git(BARE,'rev-parse','main')===git(T,'rev-parse','HEAD')&&fs.existsSync(H+'/hook-ran'),await dock())
ok('follows origin/main',/origin\/main/.test(await dock())&&/the same/.test(await dock()),await dock())
// Someone else changes the notebook and pushes
git(H,'clone','--quiet',BARE,OTHER)
const py=fs.readFileSync(OTHER+'/latency.nb.py','utf8').replace("'checkout': 220","'checkout': 230")
fs.writeFileSync(OTHER+'/latency.nb.py',py); git(OTHER,'commit','--quiet','-am','Looser budget'); git(OTHER,'push','--quiet','origin','main')
await B(/^Pull$/).click(); await wait(4000); await shot('r2-pull')
if(await B(/^Merge$/).count()) { await B(/^Merge$/).click(); await wait(3000) }
ok('pulled into the notebook',/230/.test(await page.locator('.cell[data-type="code"]').nth(3).locator('.cm-content').innerText()),await page.locator('.cell[data-type="code"]').nth(3).locator('.cm-content').innerText())
ok('nothing left to pull',git(T,'rev-parse','HEAD')===git(BARE,'rev-parse','main')||/0 to pull|the same/.test(await dock()),await dock())
// A terminal changes the file while the Git panel is closed
await page.locator('.status-docks button',{hasText:'Outline'}).click(); await wait(500)
fs.writeFileSync(F,fs.readFileSync(F,'utf8').replace("'search': 125","'search': 140")); await wait(2500)
const notices=await page.locator('.notice').allTextContents()
ok('told outside the Git panel',notices.some(t=>/latency\.nb\.py was changed outside Tundra/.test(t)),notices)
await shot('r3-notice')
await page.locator('.notice button',{hasText:'Review in Git'}).click(); await wait(1500)
ok('the button opens Git, which shows the change',/changed outside Tundra/.test(await dock()),await dock())
// What it runs changes: asked again
git(T,'config','credential.helper','!echo hi'); await page.evaluate(()=>window.dispatchEvent(new Event('focus'))); await wait(1500)
ok('asked again after a change',/has changed since you trusted it/.test(await dock()),await dock())
await app.close(); console.log('errors',errors)
