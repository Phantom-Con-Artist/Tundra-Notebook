import {home,launch,wait,S,ROOT} from './app.mjs'
import fs from 'fs'
import {spawn} from 'child_process'
const H=home(); const c=s=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:null,outputs:[]})
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const cells=["import base64, time\nx = 2\nprint('hi', x)",`from IPython.display import Image, SVG, HTML, Audio, JSON, display\ndisplay(Image(data=base64.b64decode('${PNG}')))\ndisplay(SVG('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="teal"/><circle cx="150" cy="100" r="60" fill="gold"/></svg>'))\ndisplay(HTML('<table><tr><th>k</th></tr><tr><td>v</td></tr></table>'))\ndisplay(JSON({'a': 1}))`,"open('out.csv','w').write('a,b\\n1,2\\n'); open('fig.png','wb').write(base64.b64decode('"+PNG+"'));","y = x + 1\nraise ValueError('nope')","for i in range(6):\n    print(i, flush=True); time.sleep(1)","name = input('Your name: ')","print(x * 10)","def broken(:","time.sleep(30)"]
fs.writeFileSync(H+'/Tundra/mcp.ipynb',JSON.stringify({cells:cells.map(c),metadata:{},nbformat:4,nbformat_minor:5}))
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':JSON.stringify(y).slice(0,400))
const {app,page,errors,size,shot}=await launch(H); await size(1400,860); await wait(2500)
await page.locator('.row-main[data-path$="mcp.ipynb"]').dblclick(); await wait(2500); for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const url=fs.readFileSync(H+'/.tundra-notebook/mcp-url','utf8'); const p=spawn('node',[ROOT+'/resources/mcp/stdio-proxy.mjs','--url',url],{stdio:['pipe','pipe','inherit']}); let b='',n=0,prog=0; const w=new Map()
p.stdout.on('data',d=>{b+=d;const l=b.split('\n');b=l.pop();for(const x of l){const m=JSON.parse(x); if(m.method==='notifications/progress')prog++; w.get(m.id)?.(m)}})
const rpc=(method,params)=>new Promise(r=>{const id=++n;w.set(id,r);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}})
const call=async(name,args={},meta)=>{const t=Date.now();const m=await rpc('tools/call',{name,arguments:args,...(meta?{_meta:meta}:{})});const r=m.result??{isError:true,content:[{type:'text',text:JSON.stringify(m.error)}]};let j;try{j=JSON.parse(r.content[0].text)}catch{j=r.content[0].text};return {j,err:!!r.isError,imgs:r.content.filter(c=>c.type==='image'),ms:Date.now()-t}}
let r=await call('tundra_run_cell',{index:0}); ok('ok run',r.j.status==='ok'&&r.j.output==='hi 2'&&!r.err,r.j); console.log(JSON.stringify(r.j))
r=await call('tundra_run_cell',{index:1}); ok('all media',r.j.status==='ok'&&r.imgs.length===2&&/k\nv/.test(r.j.output),[r.j,r.imgs.length]); console.log(r.j.output.slice(0,500)); fs.writeFileSync(S+'/shots/svg.png',Buffer.from(r.imgs[1]?.data??'','base64'))
r=await call('tundra_run_cell',{index:2}); ok('written files',r.j.written?.length===2&&r.imgs.length===1,r.j); console.log(JSON.stringify(r.j.written))
r=await call('tundra_run_cell',{index:3}); ok('error reported',r.err&&r.j.status==='error'&&r.j.error.line===2&&r.j.error.name==='ValueError',r.j); console.log(JSON.stringify(r.j).slice(0,500))
r=await call('tundra_run_cell',{index:4,wait:2},{progressToken:'p'}); ok('long run returns early',r.j.status==='still_running'&&/0\n1/.test(r.j.output)&&r.ms<4000,r.j); ok('progress arrived live',prog>0,prog); r=await call('tundra_wait',{index:4}); ok('wait finishes',r.j.status==='ok'&&/5$/.test(r.j.output),r.j)
r=await call('tundra_run_cell',{index:5}); ok('needs input',r.j.status==='needs_input'&&r.ms<6000,r.j); await page.locator('.input-prompt input').fill('Ada'); await page.keyboard.press('Enter'); r=await call('tundra_wait',{index:5}); ok('answered',r.j.status==='ok',r.j)
r=await call('tundra_run_cell',{index:8,wait:1}); r=await call('tundra_interrupt'); r=await call('tundra_wait',{index:8,wait:10}); ok('interrupt',['error','stopped'].includes(r.j.status)&&r.err,r.j)
r=await call('tundra_run_cells',{which:'cells',cells:[{index:0},{index:3},{index:6}]}); ok('batch stops at failure',r.err&&r.j.cells.map(c=>c.status).join()==='ok,error,skipped',r.j.cells?.map(c=>c.status))
r=await call('tundra_run_cell',{index:6,withNeeded:true}); ok('with needed',(r.j.status??r.j.cells?.[0]?.status)==='ok',r.j)
await call('tundra_edit_cell',{index:0,source:'import base64, time\nx = 3\nprint(x)'}); r=await call('tundra_edit_cell',{index:7,source:'y = ('}); ok('syntax told at once',r.j.syntaxError?.line===1,r.j); r=await call('tundra_run_cell',{index:0}); ok('names what is out of date',r.j.nowOutOfDate?.includes('cell 7'),r.j); console.log(JSON.stringify({w:r.j.warnings,o:r.j.nowOutOfDate}))
r=await call('tundra_run_cells',{which:'out_of_date'}); console.log('out of date ran',r.j.cells?.map(c=>c.cell+':'+c.status)??r.j)
r=await call('tundra_edit_cell',{index:6,source:'q',version:'old'}); ok('stale write refused',r.err,r.j)
r=await call('tundra_read_output',{index:4,search:'3'}); ok('read output',/4: 3/.test(r.j.text),r.j)
const tools=(await rpc('tools/list',{})).result.tools; ok('hints',tools.find(t=>t.name==='tundra_read_notebook').annotations?.readOnlyHint===true&&tools.find(t=>t.name==='tundra_run_cell').annotations.readOnlyHint===false); console.log(tools.length,'tools; errors',errors); p.kill(); await app.close()
