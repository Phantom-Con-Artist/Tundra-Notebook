// Review 9 on screen, real app and kernel: old input shows in the ring and dims the output, an emptied cell is stale,
// Truth and the tab never say all current while a cell needs the person, and every export carries the same marks.
import {home,launch,wait} from './app.mjs'
import fs from 'fs'
const H=home(); const c=s=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:null,outputs:[]})
const cells=['x = 1','print(x)','y = 2\nprint(y)','z = 5','print(z)']
fs.writeFileSync(H+'/Tundra/d.ipynb',JSON.stringify({cells:cells.map(c),metadata:{},nbformat:4,nbformat_minor:5}))
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':JSON.stringify(y).slice(0,500))
const {app,page,errors,size,shot}=await launch(H); await size(1500,940); await wait(2500)
await page.locator('.row-main[data-path$="d.ipynb"]').dblclick(); await wait(2500); for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const cell=i=>page.locator('.cell[data-type="code"]').nth(i)
const run=async i=>{await cell(i).locator('.ring-button').click(); await wait(1500)}
const words=async i=>(await cell(i).locator('.margin-col .word').allTextContents()).join(' ')
const ring=i=>cell(i).locator('.ring-button svg.ring').getAttribute('data-state')
const dimmed=async i=>(await cell(i).locator('.outputs[data-old]').count())>0
const truth=()=>page.locator('.truth [role=status]').textContent()
const type=async(i,text)=>{await cell(i).locator('.cm-content').click(); await page.keyboard.press('Control+A'); if(text) await page.keyboard.type(text); else await page.keyboard.press('Delete'); await page.keyboard.press('Escape'); await wait(1200)}
const palette=async name=>{await page.keyboard.press('Control+Shift+P');await page.locator('.palette-input').fill(name);await page.keyboard.press('Enter');await wait(1500)}

for(const i of [0,1,2,3,4]) await run(i)
ok('all ran: all current',/All current/.test(await truth()),await truth())

// The maker of x changes and runs again: print(x) still shows 1
await type(0,'x = 10'); await run(0)
ok('old input: the word',/OLD INPUT/.test(await words(1)),await words(1))
ok('old input: the ring is not green',(await ring(1))==='stale',await ring(1))
ok('old input: the output is dimmed',await dimmed(1))
ok('old input: Truth counts it',/1 with old input/.test(await truth()),await truth())
await shot('d1-old-input')

// Emptied after it ran: the 2 it printed came from code that is gone
await type(2,'')
ok('emptied: stale',(await cell(2).getAttribute('data-state'))==='stale',await cell(2).getAttribute('data-state'))
ok('emptied: its output stays, dimmed',await dimmed(2))
ok('emptied: Truth says stale',/stale/.test(await truth()),await truth())
await shot('d2-emptied')

// z's maker deleted: print(z) works only because the kernel still holds z
// The emptied cell is selected after typing: one down is z = 5
await page.keyboard.press('ArrowDown'); await wait(200); await page.keyboard.press('d'); await page.keyboard.press('d'); await wait(1500)
ok('held only: UNDEFINED in the margin',/UNDEFINED/.test(await words(3)),await words(3))
ok('held only: Truth says so',/undefined/.test(await truth()),await truth())
ok('the tab is not green',(await page.locator('.tab[data-active] svg.ring, .tab.active svg.ring, .tabs svg.ring').first().getAttribute('data-state'))!=='fresh')
await shot('d3-truth')

// Exports: the same marks, said in the file and after it
const md=await page.evaluate(()=>window.tundra.exportNotebook('md'))
const mdText=fs.readFileSync(md.path,'utf8')
ok('Markdown: old input, stale, undefined',/OLD INPUT/.test(mdText)&&/STALE/.test(mdText)&&/UNDEFINED/.test(mdText),mdText)
ok('Markdown: notes after export',md.notes.length>=3,md.notes)
const py=await page.evaluate(()=>window.tundra.exportNotebook('py'))
const pyText=fs.readFileSync(py.path,'utf8')
ok('Python: the same marks',/OLD INPUT/.test(pyText)&&/UNDEFINED/.test(pyText),pyText)
await palette('Export to HTML')
const htmlPath=H+'/Tundra/d.html'
for(let i=0;i<20&&!fs.existsSync(htmlPath);i++) await wait(300)
const html=fs.existsSync(htmlPath)?fs.readFileSync(htmlPath,'utf8'):''
ok('HTML: the same marks',/OLD INPUT/.test(html)&&/STALE/.test(html)&&/UNDEFINED/.test(html),html.slice(-1500))
ok('HTML: notes shown after export',(await page.locator('text=with old input').count())>0)
await shot('d4-export-notes')

// Running the emptied cell clears what its old code showed
await page.keyboard.press('Escape'); await run(2)
ok('emptied and run: output cleared',(await cell(2).locator('.outputs').count())===0||(await cell(2).locator('.outputs').textContent()).trim()==='')
// One cell changes the output another made, through its display handle
const n=await page.locator('.cell[data-type="code"]').count()
await page.keyboard.press('Escape'); for(let i=0;i<n;i++) await page.keyboard.press('ArrowDown')
await page.keyboard.press('b'); await wait(500); await type(n,"from IPython.display import display\nh = display('v1', display_id=True)"); await run(n)
await page.keyboard.press('b'); await wait(500); await type(n+1,"h.update('v2')"); await run(n+1)
ok('changed by a current cell: nothing to say',!/UPDATED/.test(await words(n)),await words(n))
await type(n+1,"h.update('v3')")
ok('changed by a cell that changed since: UPDATED',/UPDATED/.test(await words(n)),await words(n))
ok('and its output is dimmed',await dimmed(n))
await shot('d5-changed')
await app.close(); console.log('errors',errors)
