import { useState } from 'react'
import data from '@/data/screening.json'

const at = (t: number) => data.rows.find((r) => r[0] === t)!
const say = (t: number) => (t / 100).toFixed(2)

/** A cell with real results behind it. Nothing is run here: every result was computed beforehand, for every threshold. */
export default function LiveCell() {
  const [now, setNow] = useState(50)
  const [ran, setRan] = useState(50)
  const [count, setCount] = useState(3)
  const stale = now !== ran
  const [, found, missed, needless] = at(ran)
  return (
    <div className="mx-auto max-w-[860px]">
      <div className="cell" data-state={stale ? 'stale' : 'fresh'} style={{ ['--cell' as string]: 'var(--lit)' }}>
        <div>
          <div className="run-ring"><svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="13" pathLength="100" /></svg><span>{count}</span></div>
          <span className="state-word">{stale ? 'STALE' : ''}</span>
        </div>
        <div className="min-w-0">
          <div className="cell-code">
            threshold = <span className="tok-n">{say(now)}</span>
            {stale && <span className="ran hidden sm:inline"><b>CHANGED</b> ran: <code>threshold = {say(ran)}</code></span>}
            {'\n'}screen(model, X_test, threshold)
          </div>
          <div className="cell-out" role="status" aria-live="polite">
            {found} found, <b>{missed} missed</b>, {needless} needless {needless === 1 ? 'biopsy' : 'biopsies'}
            <div className="cell-why min-h-7">{stale ? 'From the code that ran before this edit.' : ''}</div>
          </div>
        </div>
      </div>
      <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-4 sm:pl-[5.5rem]">
        <label className="flex min-w-[240px] flex-1 items-center gap-4">
          <span className="font-semibold">Threshold</span>
          <input className="slide" type="range" min={5} max={95} step={5} value={now} aria-valuetext={say(now)} onChange={(e) => setNow(Number(e.target.value))} />
        </label>
        <button type="button" className="button solid" disabled={!stale} onClick={() => { setRan(now); setCount(count + 1) }}>Run the cell</button>
        <button type="button" className="button glass" disabled={!stale} onClick={() => setNow(ran)}>Revert</button>
      </div>
    </div>
  )
}
