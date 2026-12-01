import {home,launch,wait,S,ROOT} from './app.mjs'
import fs from 'fs'
import {spawn} from 'child_process'
const H=home(); let k=0; const md=s=>({cell_type:'markdown',id:'m'+(++k),metadata:{},source:s}); const c=s=>({cell_type:'code',id:'k'+(++k),metadata:{},source:s,execution_count:null,outputs:[]})
const part=(t,p,n)=>[md('## '+t),...Array.from({length:n},(_,i)=>c(`${p}${i} = ${i?`${p}${i-1}${i>2&&i%3===0?` + ${p}${i-3}`:''} + 1`:p==='a'?'1':'a3'}`)),c(`print(${p}${n-1})`)]
fs.writeFileSync(H+'/Tundra/flow.ipynb',JSON.stringify({cells:[md('# Flow test <img src=x onerror=alert(1)>'),c('import math\nimport json'),...part('Load','a',6),...part('Clean','b',8),...part('Model','d',9),c('2+2'),md('note')],metadata:{},nbformat:4,nbformat_minor:5}))
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':JSON.stringify(y).slice(0,500))
const {app,page,errors,size}=await launch(H); await size(1400,860); await wait(2500)
await page.locator('.row-main[data-path$="flow.ipynb"]').dblclick(); await wait(2500); for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const url=fs.readFileSync(H+'/.tundra-notebook/mcp-url','utf8'); const p=spawn('node',[ROOT+'/resources/mcp/stdio-proxy.mjs','--url',url],{stdio:['pipe','pipe','inherit']}); let b='',n=0; const w=new Map()
p.stdout.on('data',d=>{b+=d;const l=b.split('\n');b=l.pop();for(const x of l){const m=JSON.parse(x); w.get(m.id)?.(m)}})
const rpc=(method,params)=>new Promise(r=>{const id=++n;w.set(id,r);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}})
const call=async(name,args={})=>{const t=Date.now();const m=await rpc('tools/call',{name,arguments:args});const r=m.result??{isError:true,content:[{type:'text',text:JSON.stringify(m.error)}]};let j;try{j=JSON.parse(r.content[0].text)}catch{j=r.content[0].text};return {j,err:!!r.isError,imgs:r.content.filter(c=>c.type==='image'),ms:Date.now()-t}}
const save=(r,f)=>r.imgs.forEach((im,i)=>fs.writeFileSync(`${S}/shots/m-${f}-${i}.png`,Buffer.from(im.data,'base64')))
for(const i of [1,3,4,5,6]) await call('tundra_run_cell',{index:i}); await call('tundra_run_cell',{index:3}); await wait(600)
let r=await call('tundra_read_flow'); console.log(String(r.j).slice(0,700)); ok('words',/takes a0 from cell 4, which ran again later/.test(r.j),r.j); r=await call('tundra_read_flow',{format:'mermaid',index:5}); ok('mermaid',String(r.j).startsWith('flowchart TD'),r.j)
r=await call('tundra_screenshot_flow',{open:'folded',width:500}); ok('folded',r.imgs.length===1&&!r.err,r.j); save(r,'folded'); console.log(r.ms,'ms')
r=await call('tundra_screenshot_flow',{index:5,width:900}); ok('one cell',r.imgs.length>=1&&!r.err,r.j); save(r,'cell'); console.log(r.ms,'ms',JSON.stringify(r.j).slice(0,200))
r=await call('tundra_screenshot_flow',{open:'all',theme:'dark',width:700}); ok('all, dark',r.imgs.length>=1&&!r.err,r.j); save(r,'all'); ok('every band shown',['Load','Clean','Model'].every(t=>JSON.stringify(r.j.pictures).includes(t)),r.j)
const many=await Promise.all([1,2,3,4].map(()=>call('tundra_screenshot_flow',{width:500}))); ok('four at once',many.every(x=>x.imgs.length),many.map(x=>x.j)); ok('windows closed',(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length))===1); ok('the panel did not open',await page.locator('.flow').count()===0)
console.log('errors',errors); p.kill(); await app.close()
