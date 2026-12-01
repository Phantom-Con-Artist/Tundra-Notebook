import * as Menu from '@radix-ui/react-dropdown-menu'
import type { AgentId } from '@shared/agent'
import { askModels, chooseModel, modelLabel, useAgentModels } from '@renderer/lib/agent-models'
import { AGENT_NAMES } from '@renderer/lib/agents'
import { Chevron } from './Icons'
import { Line, RadioItem } from './Menus'

/** Which of an agent's models answers. No model has the empty name. */
export function ModelMenu({ id, side, onClose }: { id: AgentId; side: 'top' | 'bottom'; onClose?: (e: Event) => void }) {
  const choice = useAgentModels((s) => s.choices[id] ?? null)
  const asked = useAgentModels((s) => s.lists[id])
  const list = Array.isArray(asked) ? asked : undefined
  // A choice from another day may be gone from the list, and must still be seen
  const gone = choice !== null && !list?.some((m) => m.id === choice)
  const label = modelLabel(choice, list)
  return (
    <Menu.Root modal={false} onOpenChange={(open) => open && void askModels(id)}>
      <Menu.Trigger className="chip model-chip" title={`Model for ${AGENT_NAMES[id]}: ${label}`} aria-label={`Model for ${AGENT_NAMES[id]}: ${label}`}>
        <span className="model-name">{label}</span> <Chevron />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu model-menu" align={side === 'top' ? 'start' : 'end'} side={side} sideOffset={6} loop onCloseAutoFocus={onClose}>
          <Menu.Label className="menu-group">{AGENT_NAMES[id]}</Menu.Label>
          <Menu.RadioGroup value={choice ?? ''} onValueChange={(v) => chooseModel(id, v || null)}>
            <RadioItem value="">Default model</RadioItem>
            {(gone || list) && <Line />}
            {gone && <RadioItem value={choice}>{choice}</RadioItem>}
            {list?.map((m) => <RadioItem key={m.id} value={m.id}>{m.name}</RadioItem>)}
          </Menu.RadioGroup>
          {asked === 'asking' && <p className="menu-fact" role="status">Looking for models</p>}
          {asked === 'failed' && <p className="menu-fact">{AGENT_NAMES[id]} did not list its models. Check that it works in a terminal, then open this again.</p>}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
