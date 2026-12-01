import { command, keysLabel } from '@renderer/lib/commands'
import { goHome } from '@renderer/lib/actions'
import { Mark } from './Icons'
import { KernelMenu } from './KernelMenu'
import { CompactMenu, Menus } from './Menus'
import { WindowControls } from './WindowControls'

export function TitleBar({ home }: { home: boolean }) {
  const goto = command('goto')
  return (
    <header className="title">
      <button type="button" className="mark-button" aria-label="Vault" title="Vault" onClick={goHome}>
        <Mark />
      </button>
      <Menus />
      <CompactMenu />
      <button type="button" className="goto" aria-haspopup="dialog" onClick={goto.run}>
        <span className="goto-long">{goto.title}</span>
        <span className="goto-short">Go to</span>
        <kbd>{keysLabel(goto.keys!)}</kbd>
      </button>
      {!home && <KernelMenu />}
      <WindowControls />
    </header>
  )
}
