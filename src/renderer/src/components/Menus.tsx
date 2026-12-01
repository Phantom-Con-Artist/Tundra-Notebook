import { useEffect, useState, type ReactNode } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import * as act from '@renderer/lib/actions'
import { available, command, keysLabel, MENUS, where } from '@renderer/lib/commands'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore, type Theme } from '@renderer/stores/ui-store'

/** After a menu, letters should reach the notebook again. Dialogs keep their own focus. */
export function backToNotebook(e: Event): void {
  const ui = useUiStore.getState()
  if (where() === 'vault') return
  e.preventDefault()
  if (!ui.confirm && !ui.promptRequest && !ui.shortcutsOpen && !ui.palette && !ui.truthOpen) act.focusNotebook()
}

export const Line = () => <Menu.Separator className="menu-line" />

export function Item({ children, keys, onSelect, disabled }: { children: ReactNode; keys?: string; onSelect: () => void; disabled?: boolean }) {
  return (
    <Menu.Item className="menu-item" disabled={disabled} onSelect={onSelect}>
      <span>{children}</span>
      {keys && <kbd>{keysLabel(keys)}</kbd>}
    </Menu.Item>
  )
}

export function CommandItem({ id }: { id: string }) {
  const c = command(id)
  return (
    <Item keys={c.keys} disabled={!available(c)} onSelect={c.run}>
      {c.title}
    </Item>
  )
}

const Check = () => (
  <Menu.ItemIndicator>
    <svg className="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" /></svg>
  </Menu.ItemIndicator>
)

export function RadioItem({ value, children }: { value: string; children: ReactNode }) {
  return (
    <Menu.RadioItem value={value} className="menu-item">
      <span>{children}</span>
      <Check />
    </Menu.RadioItem>
  )
}

function Themes() {
  const theme = useUiStore((s) => s.theme)
  return (
    <Menu.RadioGroup value={theme} onValueChange={(v) => useUiStore.getState().setTheme(v as Theme)}>
      <RadioItem value="system">Match system theme</RadioItem>
      <RadioItem value="light">Light theme</RadioItem>
      <RadioItem value="dark">Dark theme</RadioItem>
    </Menu.RadioGroup>
  )
}

function Recent() {
  const [recent, setRecent] = useState<Array<{ filePath: string; name: string }>>([])
  useEffect(() => {
    void window.tundra.getRecentNotebooks().then((r) => setRecent(r.slice(0, 10)))
  }, [])
  return (
    <Menu.Sub>
      <Menu.SubTrigger className="menu-item" disabled={!recent.length}>
        <span>Open recent</span>
        <svg className="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
      </Menu.SubTrigger>
      <Menu.Portal>
        <Menu.SubContent className="menu" sideOffset={4} loop>
          {recent.map((r) => (
            <Item key={r.filePath} onSelect={() => act.openPath(r.filePath)}>{r.name.replace(/\.ipynb$/, '')}</Item>
          ))}
        </Menu.SubContent>
      </Menu.Portal>
    </Menu.Sub>
  )
}

function Items({ items }: { items: string[] }) {
  return items.map((id, i) =>
    id === '-' ? <Line key={i} /> : id === 'theme' ? <Themes key={id} /> : id === 'recent' ? <Recent key={id} /> : <CommandItem key={id} id={id} />
  )
}

export function Menus() {
  // Moving along an open menubar is a habit, so one open menu follows the pointer
  const [open, setOpen] = useState<string | null>(null)
  return (
    <nav className="menubar" aria-label="Menus">
      {MENUS.map((m) => (
        <Menu.Root key={m.name} modal={false} open={open === m.name} onOpenChange={(o) => setOpen((now) => (o ? m.name : now === m.name ? null : now))}>
          <Menu.Trigger className="menu-trigger" onPointerEnter={() => open && open !== m.name && setOpen(m.name)}>{m.name}</Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="menu" align="start" sideOffset={4} loop onCloseAutoFocus={backToNotebook}>
              <Items items={m.items} />
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      ))}
    </nav>
  )
}

/** The same menus behind one button, where the window is too narrow for six. */
export function CompactMenu() {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className="menu-trigger menu-compact">Menu</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu" align="start" sideOffset={4} loop onCloseAutoFocus={backToNotebook}>
          {MENUS.map((m) => (
            <Menu.Sub key={m.name}>
              <Menu.SubTrigger className="menu-item">
                <span>{m.name}</span>
                <svg className="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
              </Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent className="menu" sideOffset={4} loop>
                  <Items items={m.items} />
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

/** One menu for every cell, opened where the cell's button or the pointer is. */
export function CellMenu() {
  const at = useUiStore((s) => s.cellMenu)
  const cell = useNotebookStore((s) => (at ? s.cellsById.get(at.id) : undefined))
  if (!at || !cell) return null
  const close = (): void => useUiStore.setState({ cellMenu: null })
  return (
    <Menu.Root key={`${at.id}-${at.x}-${at.y}`} defaultOpen modal={false} onOpenChange={(o) => !o && close()}>
      <Menu.Trigger asChild>
        <span className="menu-anchor" style={{ left: at.x, top: at.y }} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu" side="left" align="start" sideOffset={36} alignOffset={-32} loop onCloseAutoFocus={backToNotebook}>
          {cell.cell_type === 'code' && (
            <>
              <CommandItem id="runStay" />
              <CommandItem id="runAbove" />
              <CommandItem id="runBelow" />
              <CommandItem id="runNeeded" />
              <CommandItem id="runRipple" />
              <Line />
            </>
          )}
          {['insertAbove', 'insertBelow', 'moveUp', 'moveDown'].map((id) => <CommandItem key={id} id={id} />)}
          <Line />
          <Item onSelect={() => useUiStore.setState({ side: 'history', lastSide: 'history' })}>Versions of this cell</Item>
          <CommandItem id="rollback" />
          {cell.cell_type === 'code' && <CommandItem id="copyOutput" />}
          <Line />
          {['cutCell', 'copyCell', 'pasteBelow'].map((id) => <CommandItem key={id} id={id} />)}
          <Line />
          <Menu.RadioGroup value={cell.cell_type} onValueChange={(v) => void act.setType(cell.id, v as typeof cell.cell_type)}>
            <RadioItem value="code">Code</RadioItem>
            <RadioItem value="markdown">Text</RadioItem>
            <RadioItem value="raw">Raw</RadioItem>
          </Menu.RadioGroup>
          <Line />
          <CommandItem id="deleteCell" />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
