import fs from 'fs'
const {home,launch,wait}=await import((process.argv[2]??"./app.mjs"))
const H=home(); const old=(process.argv[2]??"./app.mjs").includes('old')
const cells=Array.from({length:500},(_,i)=>({cell_type:'code',id:'c'+i,metadata:{},source:`x${i} = ${i}\nprint(x${i})`,execution_count:null,outputs:[]}))
fs.writeFileSync(H+'/Tundra/big.ipynb',JSON.stringify({cells,metadata:{},nbformat:4,nbformat_minor:5}))
const {app,page,errors,size}=await launch(H); await size(1440,900); await wait(2000)
await page.locator('.row-main',{hasText:'big'}).first().dblclick(); await wait(3000)
for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
const press=k=>page.evaluate(k=>new Promise(r=>{const s=performance.now();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));requestAnimationFrame(()=>setTimeout(()=>r(performance.now()-s)))}),k)
const t=[];for(let i=0;i<30;i++)t.push(await press('j'));t.sort((a,b)=>a-b)
await page.evaluate(()=>{window.__lt=[];new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__lt.push(Math.round(e.duration)))).observe({entryTypes:['longtask']})})
const t0=Date.now(); await page.locator('.menu-trigger',{hasText:'Run'}).first().click(); await page.locator('.menu-item',{hasText:/^Run all$/}).click()
while(Date.now()-t0<60000){await wait(200); if(await page.evaluate(()=>document.querySelectorAll('.cell[data-state=fresh]').length)===500)break}
console.log((process.argv[2]??"./app.mjs"),'select',Math.round(t[15]),Math.round(t[29]),'run500 s',(Date.now()-t0)/1000,'long n/sum/max',await page.evaluate(()=>[window.__lt.length,window.__lt.reduce((a,b)=>a+b,0),Math.max(0,...window.__lt)]))
await app.close().catch(()=>{})
