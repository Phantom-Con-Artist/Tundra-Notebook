import {home,launch,wait,S} from './app.mjs'
import fs from 'fs'
import {execFileSync} from 'child_process'
const H=home(); fs.writeFileSync(H+'/.gitconfig','[user]\n name = Test\n email = t@example.com\n[init]\n defaultBranch = main\n')
const T=H+'/Tundra', F=T+'/latency.nb.py'
const git=(...a)=>execFileSync('git',a,{cwd:T,env:{...process.env,HOME:H},encoding:'utf8'}).trim()
const {app,page,errors,size,shot,theme}=await launch(H)
const ok=(n,c,x='')=>console.log(c?'PASS':'FAIL',n,c?'':x)
const cell=i=>page.locator('.cell[data-type="code"]').nth(i)
const text=i=>cell(i).locator('.cm-content').innerText()
const B=(t,o={})=>page.locator('.dock button, .panel button, button',{hasText:t,...o})
const type=async(i,s)=>{await cell(i).locator('.cm-line').first().click(); await page.keyboard.press('Home'); await page.keyboard.press('End'); await page.keyboard.type(s); await page.keyboard.press('Escape'); await wait(1800)}
const commit=async m=>{await page.fill('.commit-form input[aria-label="Commit message"]',m); await page.keyboard.press('Enter'); await wait(2200)}
const branch=()=>page.locator('.branch-line button')
await theme('light'); await size(1500,940); await wait(2500); await page.keyboard.press('Enter'); await wait(2500)
for(let i=0;i<60;i++){ if((await page.textContent('.kernel')).includes('Ready')) break; await wait(300)}
await page.locator('.status-docks button',{hasText:'Git'}).click(); await wait(1200)
await B('Create repository').click(); await wait(1500); await B(/^Commit$/).click(); await wait(2500)
await cell(0).locator('.ring-button').click(); await wait(1500)
// a branch
await branch().click(); await wait(300); await page.fill('input[aria-label="New branch"]','wider budget'); await page.keyboard.press('Enter'); await wait(1200); ok('a bad name is refused',git('branch','--show-current')==='main'); await page.locator('.dialog button').first().click().catch(()=>{}); 
await page.fill('input[aria-label="New branch"]','wider'); await page.keyboard.press('Enter'); await wait(1800); ok('on the branch',git('branch','--show-current')==='wider'&&(await branch().textContent())==='wider',git('branch'))
await shot('b1-branches'); await branch().click()
await type(1,'  # from wider'); await type(3,'  # wide'); await commit('Wider')
await branch().click(); await wait(300); await page.locator('.version',{hasText:'main'}).first().click(); await wait(300); await B('Switch to it').click(); await wait(3000)
ok('switched, and the notebook followed',git('branch','--show-current')==='main'&&!(await text(1)).includes('wider'),await text(1)); ok('output stays where code is the same',await cell(0).locator('.ring-button').count()===1)
await type(1,'  # from main'); await commit('Main')
// merge
await page.locator('.version',{hasText:'wider'}).first().click(); await wait(300); await B('Merge into main').click(); await wait(2500); await shot('b2-merge')
ok('asks about one cell',await page.locator('.conflicts li').count()===1,await page.locator('.conflicts li').count()); ok('cannot merge yet',await page.locator('button.primary[disabled]',{hasText:'to choose'}).count()===1); ok('nothing on disk',!fs.readFileSync(F,'utf8').includes('<<<<')&&!fs.existsSync(T+'/.git/MERGE_HEAD'))
await page.locator('.choices button',{hasText:'Edit'}).click(); await wait(200); await page.locator('.code-input').fill('def p95(xs):  # both\n    return 1'); await theme('dark'); await wait(300); await shot('b3-merge-dark'); await theme('light')
await page.locator('button.primary',{hasText:'Merge'}).click(); await wait(3500)
ok('merged',git('log','-1','--format=%P').split(' ').length===2&&(await text(1)).includes('# both')&&(await text(3)).includes('# wide'),await text(1)); ok('clean',git('status','--porcelain').includes('latency')===false,git('status','--porcelain'))
// set aside
await type(0,'  # aside'); await page.fill('.commit-form input[aria-label="Commit message"]','half done'); await B('Set aside',{hasText:/^Set aside$/}).click(); await wait(2500)
ok('a run stays true through it',(await cell(0).locator('.ring-button').textContent()).includes('1'),await cell(0).locator('.ring-button').textContent()); ok('set aside',!(await text(0)).includes('aside')&&git('stash','list').includes('half done'),await text(0)); await type(3,' more'); await page.locator('.version',{hasText:'half done'}).click(); await wait(300); await shot('b4-aside'); await B('Bring back').click(); await wait(2500)
ok('brought back beside newer work',(await text(0)).includes('# aside')&&(await text(3)).includes('more')&&git('stash','list')==='',await text(0))
await commit('All'); ok('history kept',git('log','--oneline').split('\n').length===5,git('log','--oneline'))
// fresh clone in the vault
git('clone','-q','.',T+'/clone'); await page.locator('button',{hasText:'Vault'}).first().click(); await wait(2500); ok('the clone is listed',(await page.locator('body').innerText()).includes('Python only'));  await shot('b5-vault')
console.log('errors',errors); await app.close()
