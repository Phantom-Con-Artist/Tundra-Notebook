import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import type { CellOutput } from '@shared/types'
import { EventDispatcher } from '../src/main/services/event-dispatcher'
import { ExecutionCoordinator } from '../src/main/services/execution-coordinator'
import { SessionManager } from '../src/main/services/session-manager'
import { isSafeExternalUrl } from '../src/main/externalUrl'

class FakeBridge extends EventEmitter {
  request = vi.fn(async () => ({}))
  isRunning(): boolean {
    return true
  }
}

function setup() {
  const dispatcher = new EventDispatcher()
  const sessions = new SessionManager({ autosaveDelayMs: 0 })
  const bridge = new FakeBridge()
  const coordinator = new ExecutionCoordinator(
    sessions,
    bridge as never,
    dispatcher,
    {} as never
  )
  const sess = sessions.getActiveSession()
  const cell = sess.store.insertCell(0, 'code', 'x')
  const send = (event: string, data: Record<string, unknown>): void => {
    dispatcher.dispatchBridgeEvent({
      protocolVersion: '1.0',
      kind: 'event',
      sessionId: sess.sessionId,
      event,
      data
    })
  }
  const outputs = (id = cell.id): CellOutput[] => sess.store.getCell(id)!.outputs
  const show = (cellId: string, displayId: string | undefined, text: string): void =>
    send('execution_display_data', {
      cellId,
      displayId,
      output: { output_type: 'display_data', data: { 'text/plain': text }, metadata: {} }
    })
  return { coordinator, bridge, sess, cell, send, outputs, show }
}

const text = (o: CellOutput): unknown => ('data' in o ? o.data['text/plain'] : undefined)

describe('Phase 3 — update_display_data', () => {
  it('updates every output with the display id, across cells, and repeatedly', () => {
    const { sess, cell, send, outputs, show } = setup()
    const other = sess.store.insertCell(1, 'code', 'y')
    show(cell.id, 'display-id-1', 'a')
    show(cell.id, undefined, 'untouched')
    show(other.id, 'display-id-1', 'a')
    for (const v of ['b', 'c']) {
      send('execution_update_display_data', {
        cellId: other.id,
        displayId: 'display-id-1',
        data: { 'text/plain': v },
        metadata: { m: 1 }
      })
    }
    expect(outputs().map(text)).toEqual(['c', 'untouched'])
    expect(outputs(other.id).map(text)).toEqual(['c'])
    expect(JSON.stringify(sess.store.serializeDocument())).not.toContain('display-id-1')
  })

  it('ignores unknown display ids', () => {
    const { send, outputs, show, cell } = setup()
    show(cell.id, 'display-id-1', 'a')
    send('execution_update_display_data', { displayId: 'nope', data: { 'text/plain': 'z' } })
    expect(outputs().map(text)).toEqual(['a'])
  })
})

describe('Phase 3 — clear_output', () => {
  it('wait=true keeps old output until the next one arrives', () => {
    const { send, outputs, show, cell } = setup()
    show(cell.id, undefined, 'old')
    send('execution_clear_output', { cellId: cell.id, wait: true })
    expect(outputs().map(text)).toEqual(['old'])
    show(cell.id, undefined, 'new')
    show(cell.id, undefined, 'newer')
    expect(outputs().map(text)).toEqual(['new', 'newer'])
  })

  it('a wait that never sees new output does not leak into a later run', async () => {
    const { send, outputs, show, cell, coordinator, bridge, sess } = setup()
    sess.kernelStatus = 'idle'
    const run = coordinator.enqueueCell(sess.sessionId, cell.id)
    await vi.waitFor(() => expect(bridge.request).toHaveBeenCalled())
    const { executionId } = (bridge.request.mock.calls as unknown as Array<[string, { executionId: string }]>)[0][1]
    show(cell.id, undefined, 'old')
    send('execution_clear_output', { cellId: cell.id, wait: true })
    send('execution_completed', { cellId: cell.id, executionId, status: 'ok' })
    await run
    show(cell.id, undefined, 'late')
    expect(outputs().map(text)).toEqual(['old', 'late'])
  })

  it('wait=true replaces coalesced stream output', () => {
    const { send, outputs, cell } = setup()
    const stream = (t: string): void =>
      send('execution_stream', { cellId: cell.id, name: 'stdout', text: t })
    stream('1')
    send('execution_clear_output', { cellId: cell.id, wait: true })
    stream('2')
    expect(outputs()).toEqual([{ output_type: 'stream', name: 'stdout', text: '2' }])
  })

  it('wait=false clears at once', () => {
    const { send, outputs, show, cell } = setup()
    show(cell.id, undefined, 'old')
    send('execution_clear_output', { cellId: cell.id, wait: false })
    expect(outputs()).toEqual([])
  })
})

describe('Phase 3 — external links', () => {
  it('only lets web and mail links leave the app', () => {
    expect(isSafeExternalUrl('https://example.com')).toBe(true)
    expect(isSafeExternalUrl('mailto:a@b.c')).toBe(true)
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://h/x', 'nope']) {
      expect(isSafeExternalUrl(bad)).toBe(false)
    }
  })
})
