import type { StateMark } from '@shared/discipline'

export interface Statement {
  hash: string
  line: number
  endLine: number
  source: string
  wholeLines: boolean
}

/** Beyond this the marks stop being readable, and the table grows quadratically. */
const MAX_STATEMENTS = 600

/** Indices of one longest common subsequence, as [ran, current] pairs. */
function commonPairs(a: Statement[], b: Statement[]): Array<[number, number]> {
  let start = 0
  while (start < a.length && start < b.length && a[start].hash === b[start].hash) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1].hash === b[endB - 1].hash) {
    endA--
    endB--
  }
  const pairs: Array<[number, number]> = []
  for (let i = 0; i < start; i++) pairs.push([i, i])

  const n = endA - start
  const m = endB - start
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] =
        a[start + i].hash === b[start + j].hash
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[start + i].hash === b[start + j].hash) pairs.push([start + i++, start + j++])
    else if (table[i + 1][j] >= table[i][j + 1]) i++
    else j++
  }
  for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k])
  return pairs
}

/** Match by content first, then by position, so a moved line stays one mark. */
export function diffStatements(ran: Statement[], current: Statement[]): StateMark[] {
  if (ran.length > MAX_STATEMENTS || current.length > MAX_STATEMENTS) return []
  const pairs = commonPairs(ran, current)
  const ranLeft = new Set(ran.keys())
  const curLeft = new Set(current.keys())
  for (const [i, j] of pairs) {
    ranLeft.delete(i)
    curLeft.delete(j)
  }

  const marks: StateMark[] = []
  for (const j of [...curLeft]) {
    const i = [...ranLeft].find((k) => ran[k].hash === current[j].hash)
    if (i === undefined) continue
    ranLeft.delete(i)
    curLeft.delete(j)
    const { line, endLine } = current[j]
    marks.push({ kind: 'moved', line, endLine, revertible: false })
  }

  let prevI = -1
  let prevJ = -1
  for (const [i, j] of [...pairs, [ran.length, current.length] as [number, number]]) {
    const gone = [...ranLeft].filter((k) => k > prevI && k < i)
    const added = [...curLeft].filter((k) => k > prevJ && k < j)
    for (let k = 0; k < Math.max(gone.length, added.length); k++) {
      const was = ran[gone[k]]
      const now = current[added[k]]
      if (was && now) {
        marks.push({
          kind: 'changed',
          line: now.line,
          endLine: now.endLine,
          ranSource: was.source,
          revertible: was.wholeLines && now.wholeLines
        })
      } else if (now) {
        marks.push({ kind: 'new', line: now.line, endLine: now.endLine, revertible: false })
      } else {
        const after = current[added.length ? added[added.length - 1] : prevJ]
        const line = after?.endLine ?? 0
        const next = current[added.length ? added[added.length - 1] + 1 : prevJ + 1]
        marks.push({
          kind: 'removed',
          line,
          endLine: line,
          ranSource: was.source,
          revertible: was.wholeLines && next?.line !== line
        })
      }
    }
    prevI = i
    prevJ = j
  }
  return marks.sort((x, y) => x.line - y.line)
}
