import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { focusNotebook } from '@renderer/lib/actions'
import { COMMANDS, keysLabel, where } from '@renderer/lib/commands'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { CrossIcon } from './Icons'

/** Keys the editor owns, beside the commands in the registry. */
const EDITOR: Array<[string, string]> = [['Esc', 'Command mode'], ['Tab', 'Complete or indent'], ['Mod+/', 'Comment'], ['Mod+Z', 'Undo'], ['Mod+F', 'Find in cell']]
const SELECT: Array<[string, string]> = [['↑ ↓ or K J', 'Select a cell']]

function Shortcuts() {
  const groups = (['Edit', 'Run', 'Kernel', 'Go', 'View', 'File'] as const).map((g) => {
    const keys = COMMANDS.filter((c) => c.group === g && c.keys).map((c): [string, string] => [c.keys!, c.title])
    return [g, g === 'Go' ? [...SELECT, ...keys] : keys] as const
  })
  return (
    <div className="shortcuts">
      {[...groups, ['In the editor', EDITOR] as const].map(([group, keys]) => (
        <section key={group}>
          <h3>{group}</h3>
          <dl>
            {keys.map(([k, what]) => (
              <div key={k + what}><dt><kbd>{keysLabel(k)}</kbd></dt><dd>{what}</dd></div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}

/** Dialogs are often opened by a key, so there is no button to return to. */
function refocus(e: Event): void {
  if (where() === 'vault') return
  e.preventDefault()
  focusNotebook()
}

function Prompt() {
  const request = useUiStore((s) => s.promptRequest)
  const [value, setValue] = useState('')
  useEffect(() => setValue(request?.value ?? ''), [request])
  return (
    <Dialog.Root open={request !== null} onOpenChange={(o) => !o && request?.resolve(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content className="dialog" onCloseAutoFocus={refocus} aria-describedby={undefined}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (value.trim()) request?.resolve(value.trim())
            }}
          >
            <Dialog.Title>{request?.title}</Dialog.Title>
            {request?.body && <p className="dialog-body">{request.body}</p>}
            <label className="field">
              <span className="meta">{request?.label}</span>
              <input className="input" autoFocus type={request?.secret ? 'password' : 'text'} autoComplete="off" spellCheck={!request?.secret && undefined} value={value} maxLength={request?.secret ? 8000 : 120} onFocus={(e) => e.target.select()} onChange={(e) => setValue(e.target.value)} />
            </label>
            <div className="dialog-acts">
              <button type="button" className="button" onClick={() => request?.resolve(null)}>Cancel</button>
              <button type="submit" className="button primary" disabled={!value.trim()}>{request?.action}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** What to know about a file before relying on it. */
function ExportNotes() {
  const done = useUiStore((s) => s.exportNotes)
  const close = (): void => useUiStore.setState({ exportNotes: null })
  return (
    <Dialog.Root open={done !== null} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content className="dialog" onCloseAutoFocus={refocus}>
          <Dialog.Title>Exported {done?.path.split(/[\\/]/).at(-1)}</Dialog.Title>
          <Dialog.Description>Before relying on it:</Dialog.Description>
          <ul className="export-notes">{done?.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          {done && done.pins.length > 0 && <p>Pinned: <span className="mono">{done.pins.join(', ')}</span></p>}
          <div className="dialog-acts">
            <button type="button" className="button" onClick={() => { close(); void window.tundra.revealExport() }}>Show in folder</button>
            <button type="button" className="button primary" autoFocus onClick={close}>Done</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Dialogs() {
  const confirm = useUiStore((s) => s.confirm)
  const shortcuts = useUiStore((s) => s.shortcutsOpen)
  return (
    <>
      <Prompt />
      <ExportNotes />
      <Dialog.Root open={confirm !== null} onOpenChange={(o) => !o && confirm?.resolve(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="scrim" />
          <Dialog.Content className="dialog" onCloseAutoFocus={refocus}>
            <Dialog.Title>{confirm?.title}</Dialog.Title>
            <Dialog.Description>{confirm?.body}</Dialog.Description>
            <div className="dialog-acts">
              <button type="button" className="button" onClick={() => confirm?.resolve(null)}>Cancel</button>
              {confirm?.actions.map((a, i) => (
                <button
                  key={a.value}
                  type="button"
                  autoFocus={i === confirm.actions.length - 1}
                  className={`button ${a.danger ? 'danger' : a.plain ? 'framed' : 'primary'}`}
                  onClick={() => confirm.resolve(a.value)}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={shortcuts} onOpenChange={(shortcutsOpen) => useUiStore.setState({ shortcutsOpen })}>
        <Dialog.Portal>
          <Dialog.Overlay className="scrim" />
          <Dialog.Content className="dialog dialog-wide" onCloseAutoFocus={refocus} aria-describedby={undefined}>
            <Dialog.Title>Keyboard shortcuts</Dialog.Title>
            <Shortcuts />
            <Dialog.Close className="icon dialog-close" aria-label="Close"><CrossIcon /></Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}

export function Notices() {
  const notices = useNotebookStore((s) => s.notices)
  const dismiss = useNotebookStore((s) => s.dismiss)
  return (
    <div className="notices" role="status">
      {notices.map((n) => (
        <div key={n.id} className="notice">
          <span>{n.text}</span>
          {n.action && (
            <button type="button" onClick={() => { dismiss(n.id); n.action!.run() }}>{n.action.label}</button>
          )}
          <button type="button" className="icon" aria-label="Dismiss" onClick={() => dismiss(n.id)}><CrossIcon /></button>
        </div>
      ))}
    </div>
  )
}
