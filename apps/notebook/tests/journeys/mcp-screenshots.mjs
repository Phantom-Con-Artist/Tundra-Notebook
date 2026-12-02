import {home,launch,wait,S,ROOT} from './app.mjs'
import fs from 'fs'
import {spawn} from 'child_process'
const H=home()
const md=s=>({cell_type:'markdown',id:Math.random().toString(36).slice(2,10),metadata:{},source:s}); const c=(s,o=[])=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:null,outputs:o})
const html=h=>({output_type:'display_data',metadata:{},data:{'text/html':h,'text/plain':'x'}})
const cells=[md('# Picture test\n\nSome *text* with $x^2$.'),c("import math\nvalues = [math.sin(i / 6) for i in range(40)]  # a wave\nprint(len(values))"),
c("from IPython.display import SVG\nSVG('<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"500\" height=\"220\"><rect width=\"500\" height=\"220\" fill=\"white\"/><polyline fill=\"none\" stroke=\"teal\" stroke-width=\"4\" points=\"' + ' '.join(f'{i*12},{110-v*90:.0f}' for i, v in enumerate(values)) + '\"/></svg>')"),
c("from IPython.display import HTML\nHTML('<table><tr><th>k</th><th>v</th></tr>' + ''.join(f'<tr><td>{i}</td><td>{v:.3f}</td></tr>' for i, v in enumerate(values)) + '</table>')"),
c("1 / 0"),c("print('\\n'.join('line %d' % i for i in range(400)))"),c("#stale"),c("",[html('<p>static part</p><script>document.body.style.background="red"</script><img src="http://127.0.0.1:9/leak.png">')]),...Array.from({length:120},(_,i)=>c(`filler_${i} = ${i}`))]
fs.writeFileSync(H+'/Tundra/shot.ipynb',JSON.stringify({cells,metadata:{},nbformat:4,nbformat_minor:5}))
const ok=(n,x,y='')=>console.log(x?'PASS':'FAIL',n,x?'':JSON.stringify(y).slice(0,500))
const {app,page,errors,size}=await launch(H); await size(1400,860); await wait(2500)
await page.locator('.row-main[data-path$="shot.ipynb"]').dblclick(); await wait(2500); for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const url=fs.readFileSync(H+'/.tundra-notebook/mcp-url','utf8'); const p=spawn('node',[ROOT+'/resources/mcp/stdio-proxy.mjs','--url',url],{stdio:['pipe','pipe','inherit']}); let b='',n=0; const w=new Map()
p.stdout.on('data',d=>{b+=d;const l=b.split('\n');b=l.pop();for(const x of l){const m=JSON.parse(x); w.get(m.id)?.(m)}})
const rpc=(method,params)=>new Promise(r=>{const id=++n;w.set(id,r);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}})
const call=async(name,args={})=>{const t=Date.now();const m=await rpc('tools/call',{name,arguments:args});const r=m.result??{isError:true,content:[{type:'text',text:JSON.stringify(m.error)}]};let j;try{j=JSON.parse(r.content[0].text)}catch{j=r.content[0].text};const imgs=r.content.filter(c=>c.type==='image');return {j,err:!!r.isError,imgs,ms:Date.now()-t}}
const save=(r,k)=>r.imgs.forEach((im,i)=>fs.writeFileSync(`${S}/shots/s-${k}-${i}.png`,Buffer.from(im.data,'base64')))
for(const i of [1,2,3]) await call('tundra_run_cell',{index:i}); await call('tundra_run_cell',{index:4}); await call('tundra_run_cell',{index:5}); await call('tundra_edit_cell',{index:1,source:"import math\nvalues = [math.cos(i / 6) for i in range(40)]  # changed\nprint(len(values))"})
const scroll=()=>page.evaluate(()=>document.querySelector('.page').scrollTop); const before=await scroll(); const wins=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)
let r; await wait(1500); const b0=await scroll(); console.log('scroll settled',before,b0)
for(const part of ['both','input','output']){ r=await call('tundra_screenshot_cell',{index:2,part}); ok('cell '+part,r.imgs.length===1&&!r.err,r.j); save(r,'cell-'+part); console.log(r.ms,'ms',JSON.stringify(r.j).slice(0,200)) }
r=await call('tundra_screenshot_cell',{index:3,theme:'dark'}); ok('tall table, dark',r.imgs.length>=1,r.j); save(r,'table')
r=await call('tundra_screenshot_cell',{index:5}); ok('long output',r.imgs.length>=1,r.j); save(r,'long'); console.log(JSON.stringify(r.j).slice(0,600))
r=await call('tundra_screenshot_cell',{index:7}); ok('scripts named',/cell 8/.test(JSON.stringify(r.j.notes)),r.j); save(r,'script')
r=await call('tundra_screenshot_cell',{index:0}); ok('text cell',r.imgs.length===1,r.j); save(r,'text')
r=await call('tundra_screenshot_cell',{index:0,part:'output'}); ok('text has no output',r.err,r.j)
r=await call('tundra_screenshot_cell',{index:20,part:'output'}); ok('no output said',r.err,r.j)
r=await call('tundra_screenshot_cell',{index:9999}); ok('missing cell',r.err,r.j)
let from=0,seen=[],calls=0; do{ r=await call('tundra_screenshot_notebook',{fromIndex:from,pages:3}); calls++; if(calls<3)save(r,'nb'+calls); if(r.err){ok('notebook',false,r.j);break} seen.push(...r.j.pictures.flatMap(x=>x.shows)); console.log('notebook',r.ms,'ms',r.imgs.length,'images',r.j.next,JSON.stringify(r.j.notes)); from=r.j.next?Number(r.j.next.split(': ')[1]):null } while(from!==null&&calls<15)
ok('every cell shown, in order',JSON.stringify([...new Set(seen)])===JSON.stringify(cells.map((_,i)=>'cell '+(i+1))),[seen.length,seen.slice(0,30)])
const many=await Promise.all(Array.from({length:6},()=>call('tundra_screenshot_cell',{index:1}))); ok('six at once',many.every(x=>x.imgs.length===1),many.map(x=>x.j))
ok('windows closed',await wins()===1,await wins()); ok('view did not move',await scroll()===b0,[b0,await scroll()]); ok('file kept',fs.existsSync(many[0].j.pictures[0].file)); ok('same picture, same file',new Set(many.map(m=>m.j.pictures[0].file)).size===1,many.map(m=>m.j.pictures[0].file))
console.log('errors',errors); p.kill(); await app.close()
