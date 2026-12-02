import {home,launch,wait,S,ROOT} from './app.mjs'
import fs from 'fs'
import {spawn} from 'child_process'
const URLK=fs.readFileSync(process.env.KAGGLE_URL_FILE,'utf8').trim() // a file only you can read; delete it after
const kernels=async()=>(await (await fetch(URLK+'/api/kernels')).json())
const H=home(); const c=s=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:null,outputs:[]})
const cells=["import os\nx = 41\nprint(os.getcwd())","import matplotlib.pyplot as plt\nplt.plot([x, 1, x]); plt.show()","1/0","name = input('Your name: ')\nprint('hi', name)","import time\ntime.sleep(60)","print('here', x + 1)","import time\nfor i in range(5):\n    print(i, flush=True); time.sleep(1)","open('made.txt','w').write('x');"]
fs.writeFileSync(H+'/Tundra/k.ipynb',JSON.stringify({cells:cells.map(c),metadata:{},nbformat:4,nbformat_minor:5}))
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':JSON.stringify(y).slice(0,500))
const start=(await kernels()).map(k=>k.id)
const {app,page,errors,size}=await launch(H); await size(1400,860); await wait(2500)
await page.locator('.row-main[data-path$="k.ipynb"]').dblclick(); await wait(2500); for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const url=fs.readFileSync(H+'/.tundra-notebook/mcp-url','utf8'); const p=spawn('node',[ROOT+'/resources/mcp/stdio-proxy.mjs','--url',url],{stdio:['pipe','pipe','inherit']}); let b='',n=0; const w=new Map()
p.stdout.on('data',d=>{b+=d;const l=b.split('\n');b=l.pop();for(const x of l){const m=JSON.parse(x); w.get(m.id)?.(m)}})
const rpc=(method,params)=>new Promise(r=>{const id=++n;w.set(id,r);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}})
const call=async(name,args={})=>{const t=Date.now();const m=await rpc('tools/call',{name,arguments:args});const r=m.result??{isError:true,content:[{type:'text',text:JSON.stringify(m.error)}]};let j;try{j=JSON.parse(r.content[0].text)}catch{j=r.content[0].text};return {j,err:!!r.isError,imgs:r.content.filter(c=>c.type==='image'),ms:Date.now()-t,raw:JSON.stringify(m)}}
const connect=async(u,pick='Start a new kernel')=>{await page.click('.kernel');await page.getByText('Run on another machine').click();await page.locator('.dialog input').fill(u);await page.screenshot({path:S+'/shots/kg-dialog.png'});await page.keyboard.press('Enter');const b=page.getByRole('button',{name:pick});if(await b.waitFor({timeout:30000}).then(()=>true,()=>false)){await page.screenshot({path:S+'/shots/kg-choice.png'});await b.click()}}
const move=()=>page.getByRole('button',{name:'Move'}).click({timeout:4000}).catch(()=>{})
const panel=async name=>{await page.keyboard.press('Control+Shift+P');await page.locator('.palette-input').fill(name);await page.keyboard.press('Enter');await wait(400)}
let r=await call('tundra_run_cell',{index:0}); ok('local first',r.j.status==='ok',r.j)
await page.click('.kernel');await page.getByText('Run on another machine').click();await page.locator('.dialog input').fill(new URL('/k/1/wrong/proxy',URLK).href);await page.keyboard.press('Enter'); await wait(6000)
console.log('notices',await page.locator('.notice').allTextContents())
r=await call('tundra_run_cell',{index:5}); ok('wrong address keeps the kernel here',r.j.output==='here 42',r.j)
for(const x of await page.locator('.notice button[aria-label]').all()) await x.click().catch(()=>{})
await connect(URLK); await wait(600); await move()
for(let i=0;i<60;i++){ if(/Ready.*Kaggle/.test(await page.textContent('.kernel'))) break; await wait(500)} ok('connected',/Ready.*Kaggle/.test(await page.textContent('.kernel')),await page.textContent('.kernel'))
ok('one more kernel there',(await kernels()).length===start.length+1)
r=await call('tundra_read_notebook'); ok('agent told where, not the key',/on Kaggle/.test(r.raw)&&!r.raw.includes('eyJ'),r.raw.slice(0,300))
r=await call('tundra_run_cell',{index:5}); ok('old variables gone',r.j.status==='error'&&r.j.error.name==='NameError',r.j)
r=await call('tundra_run_cell',{index:0}); ok('runs on Kaggle',/kaggle/.test(r.j.output),r.j); console.log(r.ms,'ms')
r=await call('tundra_run_cell',{index:1}); ok('plot',r.j.status==='ok'&&r.imgs.length===1,r.j)
r=await call('tundra_run_cell',{index:2}); ok('error',r.j.status==='error'&&r.j.error.line===1,r.j)
r=await call('tundra_run_cell',{index:6,wait:2}); ok('live',r.j.status==='still_running'&&/0/.test(r.j.output),r.j); r=await call('tundra_wait',{index:6}); ok('ends',r.j.status==='ok'&&/4$/.test(r.j.output),r.j)
r=await call('tundra_run_cell',{index:3}); ok('needs input',r.j.status==='needs_input',r.j); await page.locator('.input-prompt input').fill('Ada'); await page.keyboard.press('Enter'); r=await call('tundra_wait',{index:3}); ok('answered',/hi Ada/.test(r.j.output),r.j)
r=await call('tundra_run_cell',{index:4,wait:2}); await call('tundra_interrupt'); r=await call('tundra_wait',{index:4,wait:15}); ok('interrupt',r.err&&/Interrupt/.test(JSON.stringify(r.j)),r.j)
r=await call('tundra_run_cell',{index:7}); ok('claims no local files',r.j.status==='ok'&&!r.j.written,r.j)
r=await call('tundra_inspect_variables'); ok('variables',/"x"/.test(r.raw.replace(/\\/g,'')),r.j)
r=await call('tundra_install_packages',{packages:['six']}); ok('agent installs there',!r.err,r.j)
r=await call('tundra_list_packages'); ok('agent lists packages there',Array.isArray(r.j)&&r.j.some(p=>p.name==='six'),r.raw.slice(0,200))
await panel('Packages'); for(let i=0;i<60;i++){ if(await page.locator('.pkg-group').count()) break; await wait(500)} await page.screenshot({path:S+'/shots/kg-packages.png'}); ok('packages panel reads Kaggle',/Python on Kaggle/.test(await page.textContent('.dock-left'))&&await page.locator('.pkg-group').count()>0,await page.textContent('.dock-left'))
await page.locator('.pkg-form input').fill('tundra-not-a-real-package-zz'); await page.keyboard.press('Enter'); for(let i=0;i<120;i++){ if(await page.locator('.dock-left pre.trace').count()) break; await wait(500)} ok('a failed install says why',/tundra-not-a-real-package-zz/i.test(await page.textContent('.dock-left')),(await page.textContent('.dock-left')).slice(0,300))
await panel('Runtime'); for(let i=0;i<40;i++){ if(await page.locator('.files li').count()) break; await wait(500)} await page.screenshot({path:S+'/shots/kg-files.png'}); ok('files there, with what a cell wrote',/made\.txt/.test(await page.textContent('.files')),await page.textContent('.dock-left'))
await page.getByRole('button',{name:'Up a folder'}).click(); for(let i=0;i<20;i++){ if(/input\//.test(await page.textContent('.files').catch(()=>''))) break; await wait(500)} ok('up a folder shows the inputs',/input\//.test(await page.textContent('.files')),await page.textContent('.dock-left'))
await page.getByRole('button',{name:"The kernel's folder"}).click(); await wait(1500); ok('back to the kernel folder',/working/.test(await page.textContent('.files-path')),await page.textContent('.files-path')); await page.keyboard.press('Control+b').catch(()=>{})
r=await call('tundra_screenshot_cell',{index:1}); ok('picture',r.imgs.length===1); fs.writeFileSync(S+'/shots/kg-cell.png',Buffer.from(r.imgs[0].data,'base64'))
await page.click('.kernel'); await wait(300); await page.screenshot({path:S+'/shots/kg-menu.png'}); await page.keyboard.press('Escape'); await page.keyboard.press('Control+Shift+P').catch(()=>{}); await page.keyboard.press('Escape')
await page.evaluate(()=>window.tundra.restartKernel()).catch(e=>console.log('restart',String(e).slice(0,200))); await wait(1500); r=await call('tundra_run_cell',{index:5}); ok('restart clears',r.j.status==='error'&&r.j.error?.name==='NameError',r.j)
r=await call('tundra_run_cell',{index:0}); ok('runs after restart',r.j.status==='ok',r.j)
// the kernel there dies by itself
const mine=(await kernels()).find(k=>!start.includes(k.id)); await call('tundra_edit_cell',{index:4,source:'import os\nos._exit(1)'}); r=await call('tundra_run_cell',{index:4,wait:30}); ok('death there is told',r.err&&/memory|stopped/.test(JSON.stringify(r.j)),r.j); console.log(r.ms,JSON.stringify(r.j).slice(0,300)); console.log((await page.textContent('.kernel')))
r=await call('tundra_run_cell',{index:5}); ok('next run starts over there',/Kaggle/.test(await page.textContent('.kernel'))&&r.j.error?.name==='NameError',r.j); ok('no kernel left over',(await kernels()).length===start.length+1,await kernels())
await call('tundra_save_notebook'); await wait(800)
const grep=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>{const f=d+'/'+e.name;if(e.isSymbolicLink())return[];return e.isDirectory()?grep(f):fs.readFileSync(f).includes(URLK.slice(-60,-20))?[f]:[]}); ok('key is in no file',grep(H).length===0,grep(H))
// back here
await page.click('.kernel'); await page.locator('.kernel-menu [role=menuitemradio]').first().click(); await wait(500); await page.getByRole('button',{name:'Switch'}).click().catch(()=>{}); for(let i=0;i<40;i++){ if(/Ready/.test(await page.textContent('.kernel'))&&!/Kaggle/.test(await page.textContent('.kernel'))) break; await wait(300)}
ok('back on this machine',!/Kaggle/.test(await page.textContent('.kernel')),await page.textContent('.kernel')); await wait(2500); ok('kernel there removed',(await kernels()).length===start.length,await kernels())
// quit while connected
// join the person's own kernel: nothing is made there, and leaving does not stop it
await connect(URLK,/^Join your Kaggle notebook/); await wait(600); await move(); for(let i=0;i<60;i++){ if(/Ready.*Kaggle/.test(await page.textContent('.kernel'))) break; await wait(500)}
ok('joined, nothing made',JSON.stringify((await kernels()).map(k=>k.id))===JSON.stringify(start),await kernels())
r=await call('tundra_run_cell',{index:0}); ok('runs in their kernel',r.j.status==='ok'&&/kaggle/.test(r.j.output),r.j)
await page.click('.kernel'); await wait(300); await page.screenshot({path:S+'/shots/kg-joined-menu.png'}); ok('menu says it is shared',/shared with your notebook/.test(await page.textContent('.kernel-menu')),await page.textContent('.kernel-menu')); await page.keyboard.press('Escape')
p.kill(); await app.close(); await wait(3000); ok('quitting removes it, and leaves yours',JSON.stringify((await kernels()).map(k=>k.id))===JSON.stringify(start),await kernels()); console.log('errors',errors.map(e=>e.replace(/eyJ\S+/g,'<key>')))
