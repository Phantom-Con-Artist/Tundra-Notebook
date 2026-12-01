/* Specimen behavior for design.html. Demo data only. The app's real logic lives in src/. */
const $ = (s, r = document) => r.querySelector(s)
const $$ = (s, r = document) => [...r.querySelectorAll(s)]
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
const reduced = () => document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches

const ring = (state) => `<svg class="ring" viewBox="0 0 32 32" data-state="${state}" aria-hidden="true"><circle cx="16" cy="16" r="13" pathLength="100"/></svg>`
function nbRing(states) {
  const code = states.filter((s) => s !== 'text')
  if (!code.length || code.every((s) => s === 'fresh')) return `<svg class="nb-ring" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="13" pathLength="100" data-state="${code.length ? 'fresh' : 'not_run'}"/></svg>`
  const n = code.length, gap = n === 1 ? 0 : Math.min(3, 36 / n), seg = 100 / n - gap
  return `<svg class="nb-ring" viewBox="0 0 32 32" aria-hidden="true">${code.map((s, i) => `<circle cx="16" cy="16" r="13" pathLength="100" data-state="${s}" stroke-dasharray="${seg} ${100 - seg}" stroke-dashoffset="${-((i * 100) / n + gap / 2)}"/>`).join('')}</svg>`
}
const worst = (states) => ['running', 'queued', 'error', 'stale', 'changed', 'not_run', 'unrun'].find((s) => states.includes(s)) ?? 'fresh'

/* ---------------------------------------------------------------- demo data */
const CELLS = [
  { id: 't1', md: '<h1>Order latency, demo data</h1><p>Percentiles per service. The value 95% of requests stay under. <code>p95</code> is computed from 400 samples.</p>' },
  { id: 'c1', state: 'fresh', n: 12, ms: '21 ms', src: "import random\nrandom.seed(7)\nsamples = {s: [random.gauss(mu, mu / 6) for _ in range(400)]\n           for s, mu in {'checkout': 180, 'search': 96, 'login': 60}.items()}", out: '' },
  { id: 'c2', state: 'stale', n: 13, ms: '9 ms', ran: "def p95(xs):\n    return sorted(xs)[int(len(xs) * 0.95)]\n\nfor name, xs in samples.items():\n    print(f'{name:<9} {p95(xs):6.1f}')", src: "def p95(xs):\n    return sorted(xs)[int(len(xs) * 0.95)]\n\nfor name, xs in samples.items():\n    print(f'{name:<9} {p95(xs):6.1f} ms')", out: 'checkout   227.3\nsearch     122.7\nlogin       77.6', next: 'checkout   227.3 ms\nsearch     122.7 ms\nlogin       77.6 ms' },
  { id: 't2', md: '<h2>Budget check</h2>' },
  { id: 'c3', state: 'fresh', n: 14, ms: '12 ms', src: 'table(p95(xs) for xs in samples.values())', html: '<table class="table"><thead><tr><th scope="col">service</th><th scope="col" class="n">p95 ms</th></tr></thead><tbody><tr><td>checkout</td><td class="n">227.3</td></tr><tr><td>search</td><td class="n">122.7</td></tr><tr><td>login</td><td class="n">77.6</td></tr></tbody></table>' },
  { id: 'c4', state: 'error', n: 15, ms: '4 ms', src: "budget = {'checkout': 220, 'search': 125}\nfor name in budget:\n    assert p95(samples[name]) < budget[name], name", fail: true },
  { id: 'c5', state: 'not_run', src: "note = input('Label this run: ')\nprint('saved as', note)", next: "saved as baseline" }
]
const NOTEBOOKS = [
  { name: 'latency', title: 'Order latency, demo data', folder: '', say: '3 ran, 1 failed, 1 not run', time: '5 min ago', group: 'Today', layers: ['text', 'ran', 'changed', 'text', 'ran', 'error', 'unrun'] },
  { name: 'tokenizer-bench', title: 'Tokenizer benchmark, demo data', folder: 'models', say: '1 failed, 1 not run', time: '2 hours ago', group: 'Today', layers: ['text', 'ran', 'ran', 'ran', 'ran', 'error', 'ran', 'ran', 'unrun'] },
  { name: 'churn', title: 'Churn model, demo data', folder: 'models', say: 'All ran', time: 'yesterday', group: 'Earlier', layers: ['text', ...Array(9).fill('ran')] },
  { name: 'stations', title: 'Station readings, demo data', folder: 'field', say: '2 edited since they ran', time: '3 days ago', group: 'Earlier', layers: ['text', 'ran', 'changed', 'ran', 'ran', 'changed', 'text', 'ran'] },
  { name: 'scratch', title: '', folder: '', say: 'Never run', time: '12 Oct 2026', group: 'Earlier', layers: ['text', 'unrun'] }
]

/* -------------------------------------------------------------- highlighting */
function paint(line) {
  const re = /(#.*$)|(f?'[^']*')|\b(import|from|def|return|for|in|assert|if|else|print)\b|\b(\d+(?:\.\d+)?)\b|\b([a-zA-Z_]\w*)(?=\()/g
  let out = '', at = 0
  for (const m of line.matchAll(re)) {
    out += esc(line.slice(at, m.index))
    const cls = m[1] ? 'com' : m[2] ? 'str' : m[3] ? 'kw' : m[4] ? 'num' : 'fn'
    out += `<span class="${cls}">${esc(m[0])}</span>`
    at = m.index + m[0].length
  }
  return out + esc(line.slice(at))
}
const norm = (l) => l.replace(/#.*$/, '').trim()
function code(c) {
  const ran = (c.ran ?? c.src).split('\n')
  return c.src.split('\n').map((l, i) => {
    const changed = c.state === 'stale' && ran[i] !== undefined && norm(ran[i]) !== norm(l)
    const fresh = c.state === 'stale' && ran[i] === undefined
    const note = changed && sel.id === c.id ? `<span class="note"><span class="word">CHANGED</span> ran: <code>${esc(ran[i].trim())}</code><button type="button" class="link" data-revert="${c.id}">Revert</button></span>` : ''
    return `<span class="line"${changed ? ' data-mark="changed"' : fresh ? ' data-mark="new"' : ''} data-n="${i + 1}">${paint(l) || ' '}${note}</span>`
  }).join('')
}

/* ------------------------------------------------------------------ notebook */
const sel = { id: 'c2', mode: 'command' }
let count = 15, view = 'notebook', queue = []
const byId = (id) => CELLS.find((c) => c.id === id)
const codeCells = () => CELLS.filter((c) => !c.md)
const WORD = { stale: 'STALE', error: 'ERROR', running: 'RUNNING', not_run: 'NOT RUN' }
const SAY = { fresh: 'Output matches this code.', stale: 'The code changed after it ran.', error: 'The last run failed.', running: 'Running now.', not_run: 'Not run in this kernel.', queued: 'Waiting for earlier cells.' }

function failure(c) {
  return `<div class="failure"><p class="failure-head"><b>AssertionError</b> checkout</p><p class="failure-acts"><button type="button" class="link" data-line="3" data-cell="${c.id}">Go to line 3</button><button type="button" class="link" data-copy>Copy</button><button type="button" class="link" aria-expanded="${!!c.open}" data-trace="${c.id}">${c.open ? 'Hide traceback' : 'Traceback'}</button></p></div>${c.open ? `<pre class="out trace">Cell In[${c.n}], line 3\n      1 budget = {'checkout': 220, 'search': 125}\n      2 for name in budget:\n----> 3     assert p95(samples[name]) &lt; budget[name], name</pre>` : ''}`
}
function outputs(c) {
  const body = c.state === 'error' ? failure(c) : c.html ?? (c.out ? `<pre class="out">${esc(c.out)}</pre>` : '')
  if (!body || (c.state === 'running')) return body && c.state === 'running' ? `<div class="outputs" data-old>${body}</div>` : ''
  const old = c.state === 'stale'
  return `<div class="outputs"${old ? ' data-old' : ''}>${body}</div>`
}
function cellHtml(c) {
  const on = sel.id === c.id
  if (c.md) return `<section class="cell" id="${c.id}" data-type="markdown" tabindex="${on ? 0 : -1}" ${on ? 'data-selected' : ''} aria-label="Text cell"><div></div><div class="body"><div class="prose">${c.md}</div></div></section><div class="between"><button type="button" tabindex="-1">Code</button><button type="button" tabindex="-1">Text</button></div>`
  const w = c.state === 'queued' ? `QUEUED ${queue.indexOf(c.id) + 1}` : WORD[c.state]
  const busy = c.state === 'running'
  return `<section class="cell" id="${c.id}" data-type="code" data-state="${c.state}" ${on ? 'data-selected' : ''} ${on && sel.mode === 'edit' ? 'data-editing' : ''} tabindex="${on ? 0 : -1}" aria-label="Code cell. ${SAY[c.state]}">
<div class="margin-col" data-state="${c.state}"><button type="button" class="ring-button" tabindex="-1" data-run="${c.id}" aria-label="${busy ? 'Interrupt' : 'Run cell'}" title="${SAY[c.state]}">${ring(c.state)}<span class="ring-num">${busy ? '' : (c.n ?? '')}</span><svg class="ring-act" viewBox="0 0 12 12" aria-hidden="true">${busy ? '<path d="M2 2h8v8H2z"/>' : '<path d="M3 1.2 10.6 6 3 10.8z"/>'}</svg></button>${w ? `<span class="word" style="color:var(--${c.state === 'not_run' ? 'idle' : c.state === 'queued' ? 'running' : c.state})">${w}</span>` : ''}</div>
<div class="body"><div class="frame"><div class="panel"><pre class="code" data-code="${c.id}" spellcheck="false">${code(c)}</pre></div></div>${outputs(c)}${on && c.ms && c.state !== 'running' ? `<p class="foot">${c.state === 'stale' ? 'Output is from the code that ran before this edit' : c.state === 'error' ? `Failed after ${c.ms}` : `Ran in ${c.ms}`}</p>` : ''}</div>
<button type="button" class="icon cell-more" aria-label="Cell actions" title="Cell actions"><svg viewBox="0 0 16 16"><path d="M3 8h.01M8 8h.01M13 8h.01" stroke-width="2.4"/></svg></button></section><div class="between"><button type="button" tabindex="-1">Code</button><button type="button" tabindex="-1">Text</button></div>`
}
function render() {
  if (document.activeElement?.isContentEditable) return
  const top = $('.page').scrollTop
  $('.sheet').innerHTML = CELLS.map(cellHtml).join('')
  $('.page').scrollTop = top
  const states = codeCells().map((c) => c.state)
  const k = (s) => states.filter((x) => x === s).length
  const parts = [[k('running') + k('queued'), 'running', 'running'], [k('error'), k('error') === 1 ? 'error' : 'errors', 'error'], [k('stale'), 'stale', 'stale'], [k('not_run'), 'not run', 'idle']].filter((p) => p[0])
  $('.truth').innerHTML = nbRing(states) + (parts.length ? `<span>${parts.map(([n, w, c]) => `<span class="say-${c}">${n} ${w}</span>`).join(', ')}</span>` : '<span class="say-fresh">All current</span>')
  $('#tab-ring').innerHTML = ring(worst(states))
  $('#run-stale').hidden = !k('stale'); $('#run-stale').textContent = `Run ${k('stale')} stale`
  $('#stop').disabled = !(k('running') + k('queued'))
  const busy = k('running') > 0
  $('.kernel').innerHTML = `${ring(busy ? 'running' : 'fresh')}<span>${busy ? 'Running' : 'Ready'}</span><span class="kernel-env">Python 3.14.10</span>`
  $('.map').innerHTML = CELLS.map((c) => `<button type="button" tabindex="-1" data-go="${c.id}" ${c.md ? '' : `data-state="${c.state}"`} ${c.id === sel.id ? 'data-selected' : ''}><i></i></button>`).join('')
  hints()
}
function hints() {
  const H = view === 'vault' ? [['/', 'search'], ['Enter', 'open'], ['F2', 'rename'], ['Ctrl+N', 'new notebook'], ['Ctrl+O', 'open file'], ['Ctrl+P', 'go to']]
    : sel.mode === 'edit' ? [['Shift+Enter', 'run'], ['Esc', 'command mode'], ['Tab', 'complete'], ['Ctrl+Shift+-', 'split'], ['Ctrl+Alt+Z', 'revert line'], ['Ctrl+P', 'go to']]
    : [['Enter', 'edit'], ['Shift+Enter', 'run'], ['A', 'above'], ['B', 'below'], ['D D', 'delete'], ['F8', 'next problem'], ['Ctrl+P', 'go to'], ['H', 'all keys']]
  $('.hints').innerHTML = H.map(([key, w]) => `<button type="button" class="hint" tabindex="-1"><kbd>${key}</kbd> ${w}</button>`).join('')
  $('.status-mode').textContent = view === 'vault' ? 'Vault' : sel.mode === 'edit' ? 'Edit' : 'Command'
}
function select(id, mode = 'command') { sel.id = id; sel.mode = mode; render(); const el = document.getElementById(id); el?.scrollIntoView({ block: 'nearest' }); if (mode === 'edit') edit(id); else el?.focus({ preventScroll: true }) }
function edit(id) {
  const c = byId(id); if (!c || c.md) return
  const pre = $(`[data-code="${id}"]`); pre.textContent = c.src; pre.contentEditable = 'plaintext-only'; pre.focus()
  const r = document.createRange(); r.selectNodeContents(pre); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r)
  pre.oninput = () => { c.src = pre.textContent.replace(/\n$/, ''); judge(c); const s = document.getElementById(id); s.dataset.state = c.state; $('.margin-col', s).dataset.state = c.state; $('.ring', s).dataset.state = c.state }
  pre.onblur = () => { pre.contentEditable = 'false'; if (sel.id === id) sel.mode = 'command'; render() }
}
function judge(c) {
  if (c.state === 'not_run' || c.state === 'running') return
  const ran = c.ran ?? (c.ran = c.kept ?? c.src)
  const same = c.src.split('\n').map(norm).filter(Boolean).join('\n') === ran.split('\n').map(norm).filter(Boolean).join('\n')
  c.state = same ? (c.failed || c.fail && c.state === 'error' ? 'error' : 'fresh') : c.state === 'error' ? 'error' : 'stale'
}
function run(ids) { ids.forEach((id) => { const c = byId(id); if (c && !c.md && !queue.includes(id) && c.state !== 'running') { c.was = c.state; c.state = 'queued'; queue.push(id) } }); render(); pump() }
let busy = false
function pump() {
  if (busy || !queue.length) return
  const c = byId(queue.shift()); busy = true; c.state = 'running'; c.kept = c.ran = c.src; render()
  setTimeout(() => {
    busy = false; c.n = ++count
    const budget = /checkout'?:\s*(\d+)/.exec(c.src)
    c.failed = c.id === 'c4' && !(budget && +budget[1] > 227)
    c.state = c.failed ? 'error' : 'fresh'
    if (c.next && !c.failed) c.out = c.next
    if (c.id === 'c4' && !c.failed) c.out = ''
    if (c.failed) { queue.forEach((id) => { byId(id).state = byId(id).was ?? 'not_run' }); queue = [] }
    render(); pump()
  }, reduced() ? 300 : 900)
}
CELLS.forEach((c) => { if (!c.md && !c.ran) c.ran = c.src })

/* --------------------------------------------------------------------- vault */
const sayHtml = (s) => s.replace(/\d+ failed/, '<span class="say-error">$&</span>').replace(/\d+ edited since they ran/, '<span class="say-stale">$&</span>')
let picked = 'latency', query = ''
function vault() {
  const shown = NOTEBOOKS.filter((n) => `${n.name} ${n.title} ${n.folder}`.toLowerCase().includes(query.toLowerCase()))
  const groups = [...new Set(shown.map((n) => n.group))]
  $('#rows').innerHTML = shown.length ? groups.map((g) => `<h3 class="group-name">${g}</h3><ul class="rows">${shown.filter((n) => n.group === g).map((n) => `<li class="row" ${picked === n.name ? 'data-selected' : ''}><button type="button" class="row-main" data-nb="${n.name}">${nbRing(n.layers)}<span class="row-id"><span class="row-name">${n.name}</span>${n.title ? `<span class="row-title">${n.title}</span>` : ''}</span><span class="row-say">${sayHtml(n.say)}</span><span class="row-time">${n.time}</span></button><button type="button" class="icon" aria-label="Actions for ${n.name}"><svg viewBox="0 0 16 16"><path d="M3 8h.01M8 8h.01M13 8h.01" stroke-width="2.4"/></svg></button></li>`).join('')}</ul>`).join('') : `<p>No notebook matches "${esc(query)}". <button type="button" class="link">Create "${esc(query)}"</button></p>`
  const n = NOTEBOOKS.find((x) => x.name === picked)
  $('.preview').hidden = !n
  if (n) $('.preview').innerHTML = `${nbRing(n.layers).replace('class="nb-ring"', 'class="nb-ring focal-ring"')}<h2>${n.title || n.name}</h2><p class="preview-path">~/Tundra/${n.folder ? n.folder + '/' : ''}${n.name}.ipynb</p><p class="meta">${sayHtml(n.say)}. Changed ${n.time}.</p><div class="preview-acts"><button type="button" class="button primary" data-open="${n.name}">Open</button><button type="button" class="button framed">Rename</button><button type="button" class="button framed">Duplicate</button></div><pre class="code">${CELLS[1].src.split('\n').map((l) => `<span class="line">${paint(l)}</span>`).join('')}</pre>`
}
function show(v) {
  view = v; $('#app').dataset.view = v; $('#notebook').hidden = v !== 'notebook'; $('#vault').hidden = v !== 'vault'; $('.actions').style.visibility = v === 'vault' ? 'hidden' : ''
  $('#tab-vault').toggleAttribute('data-active', v === 'vault'); $('#tab-nb').toggleAttribute('data-active', v === 'notebook')
  if (v === 'vault') vault(); hints()
}

/* ------------------------------------------------------------------- palette */
const COMMANDS = [
  ['Run and advance', 'Run', 'Shift+Enter', () => run([sel.id])], ['Run all', 'Run', '', () => run(codeCells().map((c) => c.id))],
  ['Run stale cells', 'Run', 'Ctrl+Shift+Enter', () => run(codeCells().filter((c) => c.state === 'stale').map((c) => c.id))],
  ['Next problem', 'Go', 'F8', problem], ['Restart kernel', 'Kernel', '0 0', () => dialog(true)], ['Interrupt', 'Kernel', 'I I', () => {}],
  ['Variables', 'View', 'Ctrl+B', () => dock('vars')], ['Agents', 'View', 'Ctrl+`', () => dock('agents')], ['Vault', 'Go', 'Ctrl+Shift+H', () => show('vault')],
  ['Light theme', 'View', '', () => theme('light')], ['Dark theme', 'View', '', () => theme('dark')], ['Keyboard shortcuts', 'Help', 'H', () => {}]
]
let at = 0, found = []
function palette(open) {
  $('#palette').hidden = $('#scrim').hidden = !open
  if (open) { $('#palette-in').value = open === '>' ? '> ' : ''; search(); $('#palette-in').focus() } else if (view === 'notebook') document.getElementById(sel.id)?.focus({ preventScroll: true })
}
function search() {
  const raw = $('#palette-in').value, only = raw.startsWith('>'), q = raw.replace(/^>/, '').trim().toLowerCase()
  const hit = (s) => q.split(/\s+/).every((w) => s.toLowerCase().includes(w))
  const cells = only ? [] : codeCells().filter((c) => hit(c.src)).map((c) => ({ g: 'Cells', html: `${ring(c.state)}<code class="grow mono">${esc(c.src.split('\n')[0])}</code><span class="meta">${c.n ? 'run ' + c.n : 'not run'}</span>`, go: () => select(c.id) }))
  const books = only ? [] : NOTEBOOKS.filter((n) => hit(n.name + ' ' + n.title)).map((n) => ({ g: 'Notebooks', html: `${nbRing(n.layers).replace('class="nb-ring"', 'class="nb-ring" style="font-size:18px"')}<span class="grow">${n.name} <span class="meta">${n.title}</span></span><span class="meta">${n.folder || 'Tundra'}</span>`, go: () => show(n.name === 'latency' ? 'notebook' : 'vault') }))
  const cmds = COMMANDS.filter((c) => hit(c[0] + ' ' + c[1])).map((c) => ({ g: 'Commands', html: `<span class="grow">${c[0]} <span class="meta">${c[1]}</span></span>${c[2] ? `<kbd>${c[2]}</kbd>` : ''}`, go: c[3] }))
  found = q || only ? [...cmds, ...cells, ...books] : [...cells.slice(0, 5), ...books.slice(0, 3), ...cmds.slice(0, 5)]
  at = 0; paintList()
}
function paintList() {
  let g = ''
  $('#palette-list').innerHTML = found.length ? found.map((f, i) => `${f.g !== g ? ((g = f.g), `<div class="menu-group" role="presentation">${g}</div>`) : ''}<div class="palette-item" role="option" id="po${i}" aria-selected="${i === at}" data-i="${i}">${f.html}</div>`).join('') : '<p class="meta" style="padding:12px">Nothing matches. Try a cell, a notebook name, or a command after &gt;.</p>'
  $('#palette-in').setAttribute('aria-activedescendant', found.length ? `po${at}` : '')
  document.getElementById(`po${at}`)?.scrollIntoView({ block: 'nearest' })
}
function choose(i) { const f = found[i]; palette(false); f?.go() }

/* --------------------------------------------------------------------- other */
function problem() { const p = codeCells().filter((c) => ['error', 'stale'].includes(c.state)); const i = p.findIndex((c) => c.id === sel.id); if (p.length) { show('notebook'); select(p[(i + 1) % p.length].id) } }
function dock(which) { const el = $(which === 'vars' ? '#dock-vars' : '#dock-agents'); el.hidden = !el.hidden; $(`[data-dock="${which}"]`).setAttribute('aria-pressed', String(!el.hidden)) }
function dialog(open) { $('#dialog').hidden = $('#scrim').hidden = !open; if (open) $('#dialog .danger').focus(); else document.getElementById(sel.id)?.focus() }
function theme(t) { document.documentElement.dataset.theme = t; $$('[data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === t))) }
function truth(open) {
  const el = $('#truth-pop'); el.hidden = !open; $('.truth').setAttribute('aria-expanded', String(open)); if (!open) return
  const bad = codeCells().filter((c) => ['error', 'stale', 'not_run'].includes(c.state)), states = codeCells().map((c) => c.state)
  el.innerHTML = `<div class="truth-head">${nbRing(states)}<div><b>latency</b><p class="meta">${states.filter((s) => s === 'fresh').length} of ${states.length} code cells are current.</p></div></div><ul class="truth-list">${bad.map((c) => `<li><button type="button" data-go="${c.id}">${ring(c.state)}<code>${esc(c.src.split('\n')[0])}</code><span class="word" style="color:var(--${c.state === 'not_run' ? 'idle' : c.state})">${WORD[c.state]}</span></button></li>`).join('')}</ul><button type="button" class="button primary" data-cmd="stale">Run ${states.filter((s) => s === 'stale').length} stale</button> <button type="button" class="button" data-cmd="next">Next problem</button>`
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-run],[data-revert],[data-line],[data-trace],[data-go],[data-nb],[data-open],[data-i],[data-dock],[data-theme-set],[data-cmd],[data-motion-set]')
  if (!e.target.closest('.truth, #truth-pop')) truth(false)
  if (e.target.closest('.truth')) return truth($('#truth-pop').hidden)
  if (!t) {
    const cell = e.target.closest('#notebook .cell')
    if (cell) { const c = byId(cell.id); if (c && !c.md && e.target.closest('.code') && !e.target.closest('[contenteditable="plaintext-only"]')) select(cell.id, 'edit'); else if (!e.target.closest('[contenteditable="plaintext-only"], button')) select(cell.id) }
    return
  }
  const d = t.dataset
  if (d.run) { const c = byId(d.run); sel.id = d.run; if (c.state !== 'running') run([d.run]) }
  else if (d.revert) { const c = byId(d.revert); c.src = c.ran; judge(c); render() }
  else if (d.line) { select(d.cell, 'edit'); const pre = $(`[data-code="${d.cell}"]`); const txt = pre.firstChild, pos = txt.data.split('\n').slice(0, +d.line - 1).join('\n').length + 1; getSelection().collapse(txt, pos + 4) }
  else if (d.trace) { const c = byId(d.trace); c.open = !c.open; render() }
  else if (d.go) { truth(false); select(d.go) }
  else if (d.nb) { picked = d.nb; vault() }
  else if (d.open) show('notebook')
  else if (d.i) choose(+d.i)
  else if (d.dock) dock(d.dock)
  else if (d.themeSet) theme(d.themeSet)
  else if (d.motionSet) { const on = document.documentElement.dataset.motion === 'reduce'; if (on) delete document.documentElement.dataset.motion; else document.documentElement.dataset.motion = 'reduce'; t.setAttribute('aria-pressed', String(!on)) }
  else if (d.cmd === 'stale') { truth(false); COMMANDS[2][3]() } else if (d.cmd === 'next') { truth(false); problem() } else if (d.cmd === 'all') COMMANDS[1][3](); else if (d.cmd === 'run') COMMANDS[0][3]()
  else if (d.cmd === 'restart') dialog(true); else if (d.cmd === 'close-dialog') dialog(false); else if (d.cmd === 'palette') palette(true); else if (d.cmd === 'vault') show('vault'); else if (d.cmd === 'notebook') show('notebook')
})
document.addEventListener('dblclick', (e) => { const t = e.target.closest('[data-nb]'); if (t) show('notebook') })
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey
  if (!$('#palette').hidden) {
    if (e.key === 'Escape') palette(false); else if (e.key === 'ArrowDown') { at = Math.min(found.length - 1, at + 1); paintList() } else if (e.key === 'ArrowUp') { at = Math.max(0, at - 1); paintList() } else if (e.key === 'Enter') choose(at); else return
    return e.preventDefault()
  }
  if (!$('#dialog').hidden) { if (e.key === 'Escape') dialog(false); return }
  if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); return palette(e.shiftKey ? '>' : true) }
  if (mod && e.shiftKey && e.key === 'Enter') { e.preventDefault(); return COMMANDS[2][3]() }
  if (e.key === 'Escape' && !$('#truth-pop').hidden) return truth(false)
  const editing = document.activeElement?.isContentEditable
  if (editing) {
    if (e.key === 'Escape') { document.activeElement.blur(); select(sel.id) }
    else if (e.key === 'Enter' && (e.shiftKey || mod)) { e.preventDefault(); const id = sel.id; document.activeElement.blur(); run([id]); if (e.shiftKey) move(1) }
    return
  }
  if (view !== 'notebook' || !e.target.closest('.page, body') || e.target.closest('input, .doc')) return
  if (e.target.closest('button') && (e.key === 'Enter' || e.key === ' ')) return
  if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); move(1) } else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); move(-1) }
  else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); run([sel.id]); move(1) } else if (e.key === 'Enter' && mod) { e.preventDefault(); run([sel.id]) }
  else if (e.key === 'Enter') { e.preventDefault(); select(sel.id, 'edit') } else if (e.key === 'F8') { e.preventDefault(); problem() }
})
function move(n) { const i = CELLS.findIndex((c) => c.id === sel.id); const c = CELLS[Math.max(0, Math.min(CELLS.length - 1, i + n))]; select(c.id) }
$('#palette-in').addEventListener('input', search)
$('#scrim').addEventListener('click', () => { palette(false); dialog(false) })
$('#find').addEventListener('input', (e) => { query = e.target.value; vault() })
$('#resume-ring').innerHTML = nbRing(NOTEBOOKS[0].layers)
$$('[data-ring]').forEach((el) => (el.innerHTML = ring(el.dataset.ring)))
$$('[data-nbring]').forEach((el) => (el.innerHTML = nbRing(el.dataset.nbring.split(' '))))
render(); vault(); show('notebook')
