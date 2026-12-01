import {home,launch,wait,S,STUB} from './app.mjs'
import fs from 'fs'
import {execFileSync} from 'child_process'
const H=home(); fs.writeFileSync(H+'/.gitconfig','[user]\n name = Test\n email = t@example.com\n[init]\n defaultBranch = main\n')
const {app,page,errors,size,shot,theme}=await launch(H,{PATH:STUB+':'+process.env.PATH})
const ok=(n,c,x='')=>console.log(c?'PASS':'FAIL',n,c?'':x)
await theme('light'); await size(1500,940); await wait(2500)
await page.keyboard.press('Enter'); await wait(2500)
for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const states=()=>page.$$eval('.cell[data-type="code"]',a=>a.map(x=>x.dataset.state).join())
const run=async i=>{await page.locator('.cell[data-type="code"]').nth(i).locator('.ring-button').click(); await wait(1000)}
// sequence
await run(0);await run(1);await run(2);await wait(800)
await page.locator('.cell[data-type="code"]').nth(1).click({position:{x:40,y:50}}); await page.keyboard.press('Escape'); await wait(500)
ok('threads drawn', await page.locator('.threads g').count()>=2, await page.locator('.threads g').count())
console.log('foot:',await page.textContent('.cell[data-selected] .foot'))
await page.locator('.status-docks button',{hasText:'Sequence'}).click(); await wait(400); await shot('h1-sequence')
await run(0); await wait(800); ok('old input spreads', (await page.locator('.word',{hasText:'OLD INPUT'}).count())>=2, await page.locator('.word',{hasText:'OLD INPUT'}).count()); await shot('h2-oldinput')
console.log('truth:',await page.textContent('.truth'))
await page.locator('.cell[data-type="code"]').nth(2).click({position:{x:30,y:60}}); await page.keyboard.press('Escape'); await wait(300)
await page.keyboard.press('Control+Alt+Enter'); await wait(2500); ok('run with needs', (await page.locator('.word',{hasText:'OLD INPUT'}).count())===0)
// history
await page.locator('.status-docks button',{hasText:'History'}).click(); await wait(300)
await page.locator('.cell[data-type="code"]').nth(1).locator('.cm-line').first().click(); await page.keyboard.press('Control+Home'); await page.keyboard.type('broken = 1/0\n'); await page.keyboard.press('Control+Enter'); await wait(1800)
ok('broken', (await states()).split(',')[1]==='error'); await page.locator('.version').nth(1).click(); await wait(400); await shot('h3-history')
await page.keyboard.press('Control+Alt+b'); await wait(1200); ok('rollback', !(await page.locator('.cell[data-type="code"]').nth(1).locator('.cm-line').first().textContent()).startsWith('broken'))
await page.evaluate(()=>document.querySelector('.cell[data-selected]').focus()); await page.keyboard.press('d');await page.keyboard.press('d'); await wait(900); ok('deleted listed', await page.locator('h3',{hasText:'Deleted cells'}).count()===1)
await page.locator('.dock-section .version').first().click(); await page.locator('button',{hasText:'Put it back'}).click(); await wait(900); ok('put back',(await states()).split(',').length===5, await states())
// git
await page.locator('.status-docks button',{hasText:'Git'}).click(); await wait(1200); await shot('h4-git0')
await page.locator('button',{hasText:'Create repository'}).click(); await wait(1500); await page.locator('button',{hasText:/^Commit$/}).click(); await wait(2000)
ok('committed', await page.locator('.commit').count()===1); const log=()=>execFileSync('git',['log','--oneline'],{cwd:H+'/Tundra',env:{...process.env,HOME:H},encoding:'utf8'}).trim()
console.log('git log:',log()); ok('no output in commit', !execFileSync('git',['show','HEAD:latency.nb.py'],{cwd:H+'/Tundra',encoding:'utf8'}).includes('227.'))
await page.locator('.cell[data-type="code"]').nth(3).locator('.cm-line').first().click(); await page.keyboard.press('End'); await page.keyboard.type('  # wider'); await page.keyboard.press('Escape'); await wait(1800)
await page.locator('.version',{hasText:'Changed'}).click(); await wait(400); await page.fill('.commit-form input','Widen the budget'); await shot('h5-git'); await page.keyboard.press('Enter'); await wait(2000); console.log('git log:',log())
await page.locator('.commit').nth(1).click(); await wait(800); await page.locator('button',{hasText:'Restore this version'}).click(); await wait(400); await page.locator('.dialog button',{hasText:'Restore'}).click(); await wait(1500)
ok('restored commit', !(await page.locator('.cell[data-type="code"]').nth(3).textContent()).includes('wider'))
// export
for(const [id,f] of [['Python','latency.py'],['HTML','latency.html'],['PDF','latency.pdf'],['Markdown','latency.md'],['without outputs','latency clean.ipynb']]){ await page.keyboard.press('Escape'); await page.locator('.export-button').click(); await wait(250); await page.locator('.menu-item',{hasText:id}).click(); await wait(id==='PDF'?4000:2000); if(id==='Python')await shot('h6-export'); if(await page.locator('.dialog').count()) await page.locator('.dialog button',{hasText:'Done'}).click(); await wait(300); ok('export '+f, fs.existsSync(H+'/Tundra/'+f)) }
console.log(fs.readFileSync(H+'/Tundra/latency.py','utf8').slice(0,900)); console.log('pdf bytes',fs.statSync(H+'/Tundra/latency.pdf').size)
// agent chat
await page.locator('.status-docks button',{hasText:'Git'}).click(); await page.keyboard.press('Control+`'); await wait(1200); await shot('h7-agents')
await page.locator('.chat-agent',{hasText:'Claude'}).click(); await wait(250); let halo=0; for(let i=0;i<25;i++){ if(await page.locator('.page[data-agent-reading]').count()) halo++; await wait(150)} ok('reading light', halo>0); await wait(1500); await shot('h8-chat')
const lg=JSON.parse(fs.readFileSync(H+'/stub-log.json')); ok('briefed by prompt and by server', lg.prompt.includes('How to start')&&lg.instructions?.includes('How to start'))
await page.fill('.composer textarea','Make cell 3 print progress'); await page.keyboard.press('Enter')
let seen=new Set(),shotDone=false; for(let i=0;i<60;i++){ const t=await page.locator('.agent-halo').evaluateAll(a=>a.map(x=>[[...document.querySelectorAll('.cell')].indexOf(x.closest('.cell'))+1,x.textContent].join(' '))); t.forEach(x=>seen.add(x)); if(!shotDone&&await page.locator('.work-output',{hasText:'step 2'}).count()){await shot('h9-working');shotDone=true} if(await page.locator('.turn').count()===2&&!(await page.locator('.composer .danger').count())&&i>20)break; await wait(200)}
console.log('halos',[...seen]); ok('live output in chat',shotDone); await wait(1500); await shot('h10-done'); console.log('work:',await page.locator('.work-title').allTextContents())
await page.locator('.chip',{hasText:/^Edit$/}).click(); await page.fill('.composer textarea','read only please'); await page.keyboard.press('Enter'); await wait(4000); const lg2=JSON.parse(fs.readFileSync(H+'/stub-log.json')); ok('ask mode hides edit tools', !lg2.tools.includes('tundra_edit_cell')&&lg2.tools.includes('tundra_read_notebook'), lg2.tools)
await page.fill('.composer textarea','HANG'); await page.keyboard.press('Enter'); await wait(2500); await page.locator('.composer .danger').click(); await wait(3500); ok('stop', (await page.locator('.turn-meta').last().textContent()).includes('stopped'), await page.locator('.turn-meta').last().textContent())
await theme('dark'); await wait(300); await shot('h11-dark')
// connect a real CLI inside the throwaway home
await page.locator('.composer .chip').first().click(); await wait(300); await page.locator('.menu-item',{hasText:'Antigravity'}).click(); await page.evaluate(()=>0)
await page.locator('.chip',{hasText:'New chat'}).click(); await wait(400); await page.locator('.chat-agent',{hasText:'Grok'}).click(); await wait(800); await shot('h12-connect'); const body=await page.textContent('.dialog'); ok('connect asks with the command', body.includes('mcp add tundra-notebook'),body); await page.locator('.dialog button',{hasText:'Cancel'}).click()
await page.evaluate(()=>window.tundra.connectCli('grok')); await page.evaluate(()=>window.tundra.connectCli('antigravity')); await page.locator('[aria-label="Look for agents again"]').click(); await wait(5000); ok('connected shows', !(await page.locator('.chat-agent',{hasText:'Grok'}).textContent()).includes('connect once')&&!(await page.locator('.chat-agent',{hasText:'Antigravity'}).textContent()).includes('connect once'))
console.log('errors',errors); await app.close()
