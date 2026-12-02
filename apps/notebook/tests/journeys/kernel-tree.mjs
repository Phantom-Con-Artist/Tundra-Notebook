// What the kernel holds against the notebook, in the real app with a real kernel: ghosts, old values, undefined names.
import {home,launch,wait,S,ROOT} from './app.mjs'
import fs from 'fs'
import {spawn} from 'child_process'
const H=home(); const c=s=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:null,outputs:[]})
const cells=['data = [3, 1, None, 2]','data = [x for x in data if x is not None]','cfg = {"scale": 2}\nprint(len(data))','print(sum(data) * cfg["scale"])']
fs.writeFileSync(H+'/Tundra/k.ipynb',JSON.stringify({cells:cells.map(c),metadata:{},nbformat:4,nbformat_minor:5}))
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':JSON.stringify(y).slice(0,400))
const {app,page,errors,size,shot}=await launch(H); await size(1500,940); await wait(2500)
await page.locator('.row-main[data-path$="k.ipynb"]').dblclick(); await wait(2500); for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const cell=i=>page.locator('.cell[data-type="code"]').nth(i)
const run=async i=>{await cell(i).locator('.ring-button').click(); await wait(1500)}
const words=async i=>(await cell(i).locator('.margin-col .word').allTextContents()).join(' ')
const url=fs.readFileSync(H+'/.tundra-notebook/mcp-url','utf8'); const p=spawn('node',[ROOT+'/resources/mcp/stdio-proxy.mjs','--url',url],{stdio:['pipe','pipe','inherit']}); let b='',n=0; const w=new Map()
p.stdout.on('data',d=>{b+=d;const l=b.split('\n');b=l.pop();for(const x of l){const m=JSON.parse(x); w.get(m.id)?.(m)}})
const rpc=(method,params)=>new Promise(r=>{const id=++n;w.set(id,r);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}})
const call=async(name,args={})=>{const m=await rpc('tools/call',{name,arguments:args});return m.result?.content?.[0]?.text??JSON.stringify(m)}
for(const i of [0,1,2,3]) await run(i)
ok('in order: no words',[await words(0),await words(1),await words(2),await words(3)].join('')==='',[await words(1)])
// The cleaning cell is changed: run now, it would start from the list it made itself
await call('tundra_edit_cell',{index:1,source:'data = [x * 10 for x in data if x is not None]'}); await wait(1500)
ok('changed after it ran: OLD VALUE',/OLD VALUE/.test(await words(1)),await words(1))
await cell(1).locator('.margin-col').click(); await page.keyboard.press('Escape'); await wait(500)
ok('the foot says why',/data is now this cell's own result/.test(await cell(1).locator('.foot').textContent()),await cell(1).locator('.foot').textContent())
await shot('k1-old-value')
// Back as it ran: the words go
await call('tundra_edit_cell',{index:1,source:'data = [x for x in data if x is not None]'}); await wait(1500)
ok('changed back: quiet again',(await words(1))==='',await words(1))
// Cell 3 no longer makes cfg, but the kernel still holds it; cell 4 still reads it
await call('tundra_edit_cell',{index:2,source:'print(len(data))'}); await wait(1500)
ok('edited away: GHOST',/GHOST/.test(await words(2)),await words(2))
await shot('k1b-ghost')
ok('its reader: held only by the kernel',/UNDEFINED/.test(await words(3)),await words(3))
let r=await call('tundra_read_notebook'); ok('agents read it',/works now only because the kernel still holds it/.test(r)&&/cfg \(from an earlier version of cell 3\)/.test(r),r.slice(-600))
r=await call('tundra_inspect_variables'); ok('agents see who made each',/"madeBy": "cell 3"/.test(r)&&/no longer makes it/.test(r),r.slice(0,600))
await page.locator('.status-docks button',{hasText:'Sequence'}).click(); await wait(800)
ok('Sequence lists it',/Only in the kernel[\s\S]*cfg/.test(await page.textContent('.dock-left')),await page.textContent('.dock-left'))
await shot('k2-sequence')
await page.locator('.status-docks button',{hasText:'Variables'}).click(); await wait(1500)
await page.locator('.var-row',{hasText:'cfg'}).click(); await wait(800)
ok('Variables says where it came from',/earlier version of\s*cell 3/.test(await page.textContent('.dock-left')),await page.textContent('.dock-left'))
await shot('k3-variables')
// Deleted: the cell that made data is gone
await call('tundra_delete_cell',{index:2}); await wait(1500)
r=await call('tundra_read_notebook'); ok('a deleted maker is told',/cfg \(from a deleted cell\)/.test(r)&&/from a cell that was deleted/.test(r),r.slice(-500))
// A name nothing makes and the kernel lacks
await call('tundra_insert_cell',{index:3,source:'print(nowhere)'}); await wait(1500)
ok('UNDEFINED, for certain',/UNDEFINED/.test(await words(3)),await words(3))
await page.evaluate(()=>window.tundra.restartKernel()).catch(()=>{}); await wait(3500)
ok('after a restart, no ghosts',!/Only in the kernel/.test(await page.textContent('.dock-left')),await page.textContent('.dock-left'))
p.kill(); await app.close(); console.log('errors',errors)
