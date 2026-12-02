// Real GPUs, on Kaggle. KAGGLE_URL_FILE holds the address, which is a key: never commit it, delete it after.
import {home,launch,wait,S,ROOT} from './app.mjs'
import fs from 'fs'
import {spawn} from 'child_process'
const URLK=fs.readFileSync(process.env.KAGGLE_URL_FILE,'utf8').trim(); const hide=s=>String(s).replace(/eyJ[\w.\-]+/g,'<key>')
const kernels=async()=>(await (await fetch(URLK+'/api/kernels')).json())
const H=home(); const c=s=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:null,outputs:[]})
const meter=fs.readFileSync(ROOT+'/resources/python/meter.py','utf8')
const cells=['import torch, numpy as np, pandas as pd\nprint(torch.cuda.device_count())',
"t0 = torch.ones(512, 1024, 1024, device='cuda:0')",
"half = torch.full((4, 4), 2.0, device='cuda:1', dtype=torch.float16)\nbf = torch.ones(3, device='cuda:0', dtype=torch.bfloat16)\nnan = torch.tensor([1., float('nan'), float('-inf'), 4.], device='cuda:1', requires_grad=True)\nints = torch.arange(10, device='cuda:0')",
"net = torch.nn.Sequential(torch.nn.Linear(8, 64), torch.nn.ReLU(), torch.nn.Linear(64, 1))\nnet[0].to('cuda:0'); net[2].to('cuda:1')",
"one = torch.nn.Linear(8, 8).to('cuda:0')\none(torch.randn(4, 8, device='cuda:0')).pow(2).sum().backward()\nwith torch.no_grad(): one.weight[0, 0] = float('nan')",
"torch.nn.Linear(8, 8).to('cuda:0')(torch.randn(2, 8))",
"hog = [torch.ones(1024, 1024, 1024, device='cuda:0') for _ in range(20)]",
"print('alive', int(t0[0, 0, 0]))","del t0","huge = torch.ones(3_000_000_000, dtype=torch.int8, device='cuda:1')",
"import jax, jax.numpy as jnp\nprint(jax.devices())\nj = jnp.array([1., jnp.nan, 3.])",
"df = pd.DataFrame({'a': np.arange(3_000_000), 'b': np.where(np.arange(3_000_000) % 4 == 0, np.nan, 1.0)})",
`ns = {'__name__': 'm'}\nexec(${JSON.stringify(meter)}, ns)\nimport os, time, json\nm = ns['Meter'](os.getpid()); m.sample(); x = torch.randn(4000, 4000, device='cuda:0')\nfor _ in range(60): x = x @ x / x.norm()\ntorch.cuda.synchronize()\nprint('METER', json.dumps(m.sample()))`,
"st = torch.cuda.get_rng_state(0).clone()","print('same', bool((st == torch.cuda.get_rng_state(0)).all()), nan.grad is None)"]
fs.writeFileSync(H+'/Tundra/g.ipynb',JSON.stringify({cells:cells.map(c),metadata:{},nbformat:4,nbformat_minor:5}))
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':hide(JSON.stringify(y)).slice(0,700))
const start=(await kernels()).map(k=>k.id)
const {app,page,errors,size,shot}=await launch(H); await size(1500,940); await wait(2500)
await page.locator('.row-main[data-path$="g.ipynb"]').dblclick(); await wait(2500); for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const url=fs.readFileSync(H+'/.tundra-notebook/mcp-url','utf8'); const p=spawn('node',[ROOT+'/resources/mcp/stdio-proxy.mjs','--url',url],{stdio:['pipe','pipe','inherit']}); let b='',n=0; const w=new Map()
p.stdout.on('data',d=>{b+=d;const l=b.split('\n');b=l.pop();for(const x of l){const m=JSON.parse(x); w.get(m.id)?.(m)}})
const rpc=(method,params)=>new Promise(r=>{const id=++n;w.set(id,r);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}})
const call=async(name,args={})=>{const t=Date.now();const m=await rpc('tools/call',{name,arguments:args});const r=m.result??{isError:true,content:[{type:'text',text:JSON.stringify(m.error)}]};let j;try{j=JSON.parse(r.content[0].text)}catch{j=r.content[0].text};return {j,err:!!r.isError,ms:Date.now()-t,raw:JSON.stringify(m)}}
const run=async i=>{let r=await call('tundra_run_cell',{index:i,wait:60}); while(r.j?.status==='still_running') r=await call('tundra_wait',{index:i,wait:60}); return r}
const look=async(...names)=>{const r=await call('tundra_inspect_variables',{names}); return {r,d:Object.fromEntries((r.j.details??[]).map(d=>[d.name,{...d,f:Object.fromEntries(d.facts)}]))}}
try{
await page.click('.kernel');await page.getByText('Run on another machine').click();await page.locator('.dialog input').fill(URLK);await page.keyboard.press('Enter');const fresh=page.getByRole('button',{name:'Start a new kernel'});if(await fresh.waitFor({timeout:30000}).then(()=>true,()=>false)) await fresh.click();await wait(600);await page.getByRole('button',{name:'Move'}).click({timeout:4000}).catch(()=>{})
for(let i=0;i<120;i++){ if(/Ready.*Kaggle/.test(await page.textContent('.kernel'))) break; await wait(500)} ok('connected',/Ready.*Kaggle/.test(await page.textContent('.kernel')))
let r=await run(0); ok('two GPUs',r.j.output.trim()==='2',r.j); console.log('  import',r.ms,'ms',r.j.memory??'')
r=await run(1); ok('a cell says the VRAM it took',/\+2\.0 GB VRAM/.test(r.j.memory??''),r.j); console.log('  ',r.j.memory)
for(const i of [2,3,4]){ r=await run(i); ok('cell '+(i+1),r.j.status==='ok',r.j) }
let {d,r:ir}=await look('t0','half','bf','nan','ints','net','one'); console.log('  inspect 7 values',ir.ms,'ms')
ok('cuda tensor',d.t0?.f.Device==='cuda:0'&&d.t0.f.Memory==='2.0 GB'&&d.t0.f.Mean==='1'&&d.t0.notes.join().includes('sample'),d.t0)
ok('half on the second GPU',d.half?.f.Device==='cuda:1'&&d.half.f.Type==='float16'&&d.half.f.Mean==='2',d.half); ok('bfloat16',d.bf?.f.Mean==='1',d.bf); ok('NaN and inf on a GPU',d.nan?.warnings.join().includes('1 NaN')&&d.nan.warnings.join().includes('1 infinite')&&d.nan.f.Max==='4',d.nan); ok('ints',d.ints?.f.Mean==='4.5',d.ints)
ok('a model in two places is told',d.net?.warnings.join().includes('different devices'),d.net); ok('bad weight on a GPU',d.one?.warnings.join().includes('weight has 1 NaN')&&d.one.f['Gradient size']!=='none yet',d.one)
ok('agents see both GPUs',ir.j.memory?.gpus?.length===2&&/T4/.test(ir.j.memory.gpus[0].name),ir.j.memory); console.log('  ',JSON.stringify(ir.j.memory))
r=await run(5); ok('device mix-up is an error with its line',r.j.status==='error'&&/device/.test(r.j.error.message),r.j)
r=await run(6); ok('out of memory is told',r.j.status==='error'&&/OutOfMemory/.test(r.j.error.name),r.j); ok('a failed cell claims no memory',!r.j.memory,r.j.memory)
r=await run(7); ok('the kernel survives',r.j.output.trim()==='alive 1',r.j); ok('its leftovers are not blamed on the next',!/VRAM/.test(r.j.memory??''),r.j.memory)
await page.locator('.status-docks button',{hasText:'Git'}).click().catch(()=>{}); await page.evaluate(()=>0); await page.keyboard.press('Escape'); await page.locator('.menu-trigger',{hasText:'View'}).first().click(); await page.locator('.menu-item',{hasText:'Runtime'}).click(); await wait(3500); let t=await page.locator('.holds').textContent().catch(()=>''); ok('Runtime shows Kaggle’s GPUs',/Tesla T4.*cuda:0.*Tesla T4.*cuda:1/.test(t),t); console.log('  ',t); await shot('kg-runtime')
r=await run(8); ok('giving back is told',/−2\.0 GB VRAM/.test(r.j.memory??''),r.j.memory); await wait(2500)
await page.locator('button',{hasText:'Free unused memory'}).click(); await wait(6000); t=await page.locator('body').innerText(); ok('cache freed',/Freed [\d.]+ GB of GPU memory/.test(t),t.match(/Freed.*|There was nothing.*/)); console.log('  ',t.match(/Freed.*/)?.[0])
r=await run(9); ({d,r:ir}=await look('huge')); ok('3 billion values stay quick',ir.ms<8000&&d.huge?.notes.join().includes('sample'),[ir.ms,d.huge]); console.log('  ',ir.ms,'ms')
r=await run(10); console.log('  jax',r.j.output); ({d}=await look('j')); ok('JAX array on a GPU',/cuda/i.test(d.j?.f.Device??'')&&d.j.warnings.join()==='1 NaN',[r.j,d.j])
r=await run(11); ({d,r:ir}=await look('df')); ok('3 million rows',d.df?.columns?.[1].missingPercent===25,d.df); console.log('  ',ir.ms,'ms')
r=await run(12); console.log('  ',r.j.output?.slice(0,400)); let m={}; try{m=JSON.parse(r.j.output.split('METER ')[1])}catch{} ok('Tundra’s NVIDIA meter reads both',/T4 × 2/.test(m.gpuName??'')&&m.vramUsedMb>0&&m.vramTotalMb>30000,r.j)
await run(13); await look('t0','nan','one'); r=await run(14); ok('looking changes nothing there',r.j.output.trim()==='same True True',r.j)
await page.locator('.status-docks button',{hasText:'Variables'}).click(); await wait(3000); await page.locator('.var-row',{hasText:'nan'}).first().click(); await wait(3000); ok('the panel shows it',(await page.locator('.var-detail').first().textContent()).includes('cuda:1')); await shot('kg-var')
r=await call('tundra_read_notebook'); ok('no key for agents',!r.raw.includes('eyJ'))
}catch(e){console.log('STOP',hide(e).slice(0,600))}
p.kill(); await app.close(); await wait(4000); ok('its kernel is gone, yours stays',JSON.stringify((await kernels()).map(k=>k.id))===JSON.stringify(start)); console.log('errors',errors.map(hide))
