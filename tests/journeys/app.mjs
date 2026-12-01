import { _electron } from 'playwright'
import fs from 'fs'
import os from 'os'
import path from 'path'
export const ROOT=path.resolve(import.meta.dirname,'../..')
/** Homes and pictures of a run; never the real home. */
export const S=process.env.TUNDRA_RUN??path.join(os.tmpdir(),'tundra-journeys')
export const STUB=path.join(import.meta.dirname,'stub')
fs.mkdirSync(S+'/shots',{recursive:true})
const md=s=>({cell_type:'markdown',id:Math.random().toString(36).slice(2,10),metadata:{},source:s})
const code=(s,n=null,outputs=[])=>({cell_type:'code',id:Math.random().toString(36).slice(2,10),metadata:{},source:s,execution_count:n,outputs})
const nb=c=>JSON.stringify({cells:c,metadata:{},nbformat:4,nbformat_minor:5})
const out=t=>({output_type:'stream',name:'stdout',text:t})
const err={output_type:'error',ename:'ValueError',evalue:'bad shape',traceback:['Cell In[3], line 1\n----> 1 fit()']}
export function home(empty=false){
  const H=S+'/home'+(empty?'-empty':''); fs.rmSync(H,{recursive:true,force:true}); fs.mkdirSync(H+'/.tundra-notebook',{recursive:true})
  for(const d of ['bridge-env','default-kernel','envs']) fs.symlinkSync(os.homedir()+'/.tundra-notebook/'+d,H+'/.tundra-notebook/'+d)
  if(empty) return H
  fs.mkdirSync(H+'/Tundra/models',{recursive:true}); fs.mkdirSync(H+'/Tundra/field')
  const w=(p,c,age=0)=>{fs.writeFileSync(H+'/Tundra/'+p,nb(c));const t=Date.now()/1000-age;fs.utimesSync(H+'/Tundra/'+p,t,t)}
  w('latency.ipynb',[md('# Order latency, demo data\n\nPercentiles per service. The value *95% of requests* stay under. `p95` is computed from 400 samples, so $\\sigma/\\sqrt{n}$ is small.'),
   code("import random\nrandom.seed(7)\nsamples = {s: [random.gauss(mu, mu / 6) for _ in range(400)]\n           for s, mu in {'checkout': 180, 'search': 96, 'login': 60}.items()}"),
   code("def p95(xs):\n    return sorted(xs)[int(len(xs) * 0.95)]\n\nfor name, xs in samples.items():\n    print(f'{name:<9} {p95(xs):6.1f}')"),
   md('## Budget check'),
   code("from IPython.display import HTML\nHTML('<table><tr><th>service</th><th>p95 ms</th></tr>' + ''.join(f'<tr><td>{n}</td><td>{p95(x):.1f}</td></tr>' for n, x in samples.items()) + '</table>')"),
   code("budget = {'checkout': 220, 'search': 125}\nfor name in budget:\n    assert p95(samples[name]) < budget[name], name"),
   code("note = input('Label this run: ')\nprint('saved as', note)")],300)
  w('models/tokenizer-bench.ipynb',[md('# Tokenizer benchmark, demo data'),code('a=1',1),code('b=2',2),code('fit()',3,[err]),code('c',4),code('d')],7200)
  w('models/churn.ipynb',[md('# Churn model, demo data'),...Array.from({length:9},(_,i)=>code('x='+i,i+1,[out('1')]))],90000)
  w('field/stations.ipynb',[md('# Station readings, demo data'),code('r=1',1),code('s=2',2)],260000)
  w('scratch.ipynb',[code('print(1)')],4e6)
  return H
}
export async function launch(H,extra={}){
  const app=await _electron.launch({args:['--ozone-platform=headless','--no-sandbox',ROOT],cwd:ROOT,env:{...process.env,HOME:H,XDG_CONFIG_HOME:H+'/.config',...extra}})
  const page=await app.firstWindow(); const errors=[]
  page.on('pageerror',e=>errors.push(String(e))); page.on('console',m=>m.type()==='error'&&errors.push(m.text()))
  await page.waitForSelector('.app')
  const size=(w,h)=>app.evaluate(({BrowserWindow},[w,h])=>{const b=BrowserWindow.getAllWindows()[0];b.setMinimumSize(200,200);b.setSize(w,h)},[w,h])
  const shot=n=>page.screenshot({path:`${S}/shots/${n}.png`})
  const theme=t=>page.evaluate(t=>{document.documentElement.dataset.theme=t;window.dispatchEvent(new Event('tundra-theme'))},t)
  return {app,page,errors,size,shot,theme}
}
export const wait=ms=>new Promise(r=>setTimeout(r,ms))
