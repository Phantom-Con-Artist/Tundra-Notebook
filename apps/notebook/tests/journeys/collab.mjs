// Review 10 in the real app, over the stdio proxy every agent CLI uses: an agent's calls stay in its notebook
// when the person switches tabs, a halo never outlives its call, and a prompt from a killed kernel is gone.
import {home,launch,wait,ROOT} from './app.mjs'
import fs from 'fs'
import {spawn} from 'child_process'
const H=home(); const c=s=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:null,outputs:[]})
const nb=(p,cells)=>fs.writeFileSync(H+'/Tundra/'+p,JSON.stringify({cells:cells.map(c),metadata:{},nbformat:4,nbformat_minor:5}))
nb('alpha.ipynb',["name = input('Name: ')","import time\ntime.sleep(3)\nprint('done')"])
nb('beta.ipynb',['y = 1'])
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':JSON.stringify(y).slice(0,400))
const {app,page,errors,size,shot}=await launch(H); await size(1500,940); await wait(2500)
const open=async p=>{await page.locator('.tab',{hasText:'Vault'}).first().click().catch(()=>{}); await wait(600); await page.locator(`.row-main[data-path$="${p}"]`).dblclick(); await wait(2000)}
const ready=async()=>{for(let i=0;i<80;i++){ if((await page.textContent('.kernel')).includes('Ready')) return; await wait(300)}}
const tab=async name=>{await page.locator('.tab-name',{hasText:name}).click(); await wait(800)}
await open('alpha.ipynb'); await ready()
const cell=i=>page.locator('.cell[data-type="code"]').nth(i)
const url=fs.readFileSync(H+'/.tundra-notebook/mcp-url','utf8'); const p=spawn('node',[ROOT+'/resources/mcp/stdio-proxy.mjs','--url',url],{stdio:['pipe','pipe','inherit']}); let b='',n=0; const w=new Map()
p.stdout.on('data',d=>{b+=d;const l=b.split('\n');b=l.pop();for(const x of l){const m=JSON.parse(x); w.get(m.id)?.(m)}})
const rpc=(method,params)=>new Promise(r=>{const id=++n;w.set(id,r);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}})
const call=async(name,args={})=>{const m=await rpc('tools/call',{name,arguments:args});return {error:!!m.result?.isError,text:m.result?.content?.[0]?.text??JSON.stringify(m)}}

// 1. A prompt from a kernel that was killed is not waiting any more
await cell(0).locator('.ring-button').click(); await page.waitForSelector('.input-prompt',{timeout:15000}).catch(()=>{})
ok('the cell asks the person',(await page.locator('.input-prompt').count())>0)
await page.evaluate(()=>window.tundra.forceKillKernel()); await wait(2500)
const read=JSON.parse((await call('tundra_read_cell',{index:0})).text)
await call('tundra_edit_cell',{cellId:read.id,source:"print('hello')",version:read.version})
let r=JSON.parse((await call('tundra_run_cell',{cellId:read.id,wait:60})).text.replace(/^[^{[]*/,''))
const first=Array.isArray(r)?r[0]:r.reports?.[0]??r
ok('after a force-kill, a run is not told it needs input',first.status==='ok'&&/hello/.test(first.output),first)

// 2. The person switches tabs while a call runs: the halo ends, and stays ended when they come back
await call('tundra_read_notebook')
const id2=JSON.parse((await call('tundra_read_cell',{index:1})).text).id
const running=call('tundra_run_cell',{cellId:id2,wait:30})
await wait(800)
ok('a halo shows while the agent runs a cell',(await page.locator('.agent-halo').count())>0)
await open('beta.ipynb')
await running
await wait(2000)
await tab('alpha')
await wait(1800)
ok('back in the tab, the halo is gone',(await page.locator('.agent-halo').count())===0,await page.locator('.agent-halo').count())
await shot('c1-halo')

// 3. The agent read alpha; the person is now in beta: the next change is refused, and beta is untouched
await tab('beta')
const before=await page.locator('.cell').count()
r=await call('tundra_insert_cell',{source:'oops = 1'})
ok('a call after a tab switch is refused, and says why',r.error&&/switched notebooks/.test(r.text),r)
ok('the other notebook is untouched',(await page.locator('.cell').count())===before)
await call('tundra_read_notebook')
r=await call('tundra_insert_cell',{source:'z = 2'})
ok('after reading again, it works in the one in front',!r.error&&(await page.locator('.cell').count())===before+1,r)
p.kill(); await app.close(); console.log('errors',errors)
