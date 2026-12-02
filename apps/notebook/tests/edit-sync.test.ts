import { describe, expect, it } from 'vitest'
import { createEditSync } from '@renderer/lib/edit-sync'

/** A main process whose confirmations and updates can be delivered in any order. */
function rig() {
  let editor = ''
  let main = { source: '', revision: 0 }
  let seen = { ...main }
  const acks: Array<() => void> = []
  const updates: Array<() => void> = []
  const publish = (source: string): number => {
    main = { source, revision: main.revision + 1 }
    const copy = { ...main }
    updates.push(() => { seen = copy; sync.reconcile() })
    return copy.revision
  }
  const sync = createEditSync({
    send: (text) => {
      const revision = publish(text)
      return new Promise((r) => acks.push(() => r({ revision })))
    },
    latest: () => seen,
    current: () => editor,
    apply: (t) => { editor = t; applied.push(t) },
    onError: () => {}
  })
  const applied: string[] = []
  const tick = () => new Promise((r) => setImmediate(r))
  return {
    applied, publish, tick,
    type: (c: string) => { editor += c; void sync.edited(editor) },
    ack: async () => { acks.shift()!(); await tick() },
    update: async () => { updates.shift()!(); await tick() },
    editor: () => editor,
    left: () => acks.length + updates.length
  }
}

describe('edit sync', () => {
  it('confirmation before update does not undo typing (the cursor bug)', async () => {
    const r = rig()
    r.type('y')
    await r.ack()
    expect(r.editor()).toBe('y')
    r.type('e')
    await r.ack()
    await r.update()
    expect(r.editor()).toBe('ye')
    await r.update()
    expect(r.applied).toEqual([])
  })

  it('never touches the editor for its own typing, in any delivery order', async () => {
    for (let seed = 0; seed < 300; seed++) {
      let x = seed * 7919 + 1
      const rand = (): number => (x = (x * 48271) % 2147483647) / 2147483647
      const r = rig()
      let typed = ''
      let acks = 0
      let updates = 0
      while (typed.length < 12 || acks || updates) {
        const roll = rand()
        if (typed.length < 12 && roll < 0.4) { r.type('abcdefghijkl'[typed.length]); typed += '.'; acks++; updates++ }
        else if (acks && roll < 0.7) { await r.ack(); acks-- }
        else if (updates) { await r.update(); updates-- }
      }
      expect(r.applied).toEqual([])
      expect(r.editor()).toBe('abcdefghijkl')
    }
  })

  it('still accepts an edit from elsewhere, before or after confirmation', async () => {
    for (const order of ['ack-first', 'updates-first']) {
      const r = rig()
      r.type('a')
      r.publish('agent wrote this')
      if (order === 'ack-first') { await r.ack(); await r.update(); await r.update() }
      else { await r.update(); await r.update(); await r.ack() }
      expect(r.editor()).toBe('agent wrote this')
    }
  })

  it('an outside edit back to older text is not mistaken for an echo', async () => {
    const r = rig()
    r.type('a')
    await r.ack()
    await r.update()
    r.publish('')
    await r.update()
    expect(r.editor()).toBe('')
  })
})
