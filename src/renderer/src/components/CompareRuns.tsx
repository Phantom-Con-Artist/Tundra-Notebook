import { useEffect, useState } from 'react'
import type { CellVersion } from '@shared/history'
import type { CellOutput } from '@shared/types'
import { duration } from '@renderer/lib/format'
import { ago } from '@renderer/lib/vault-view'
import { Diff } from './Diff'
import { Outputs } from './outputs/Outputs'

const title = (v: CellVersion): string => `${v.status === 'ok' ? 'Ran' : v.status === 'error' ? 'Failed' : 'Stopped'}${v.durationMs != null ? ` in ${duration(v.durationMs)}` : ''}, ${ago(Date.parse(v.at))}`

/** Two runs of one cell: what changed in the code, and what each printed. */
export function CompareRuns({ cellId, before, after, close }: { cellId: string; before: CellVersion; after: CellVersion; close: () => void }) {
  const [outs, setOuts] = useState<Array<CellOutput[] | null> | null>(null)
  useEffect(() => {
    let live = true
    setOuts(null)
    void Promise.all([before, after].map((v) => window.tundra.versionOutputs(cellId, v.id).catch(() => null))).then((o) => live && setOuts(o))
    return () => {
      live = false
    }
  }, [cellId, before, after])
  return (
    <section aria-label="Compare two runs">
      <div className="dock-acts">
        <button type="button" className="button framed" onClick={close}>Back to versions</button>
      </div>
      <p className="meta">Lines marked + are from the newer run.</p>
      <Diff before={before.code} after={after.code} />
      <div className="compare">
        {[before, after].map((v, i) => (
          <section key={v.id}>
            <h3 className="group-name">{i === 0 ? 'Older' : 'Newer'}. {title(v)}</h3>
            {outs === null ? null : outs[i] === null ? <p className="meta">The output of this run was not kept.</p> : outs[i]!.length === 0 ? <p className="meta">It printed nothing.</p> : <Outputs cellId={cellId} outputs={outs[i]!} old={false} />}
          </section>
        ))}
      </div>
    </section>
  )
}
