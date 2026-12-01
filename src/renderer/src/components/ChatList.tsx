import { useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import type { ChatInfo } from '@shared/agent'
import { findChats } from '@renderer/lib/chats'
import { ago } from '@renderer/lib/vault-view'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { AgentMark } from './AgentMark'
import { DotsIcon } from './Icons'
import { Item, Line } from './Menus'

const SEARCH_FROM = 7

export function ChatRow({ chat, current, locked, onOpen }: { chat: ChatInfo; current?: boolean; locked: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="chat-row-main" aria-current={current || undefined} disabled={locked && !current} title={chat.title} onClick={onOpen}>
      <AgentMark id={chat.agentId} />
      <span className="grow">{chat.title}</span>
      <span className="meta">{current ? 'open' : ago(Date.parse(chat.updatedAt))}</span>
    </button>
  )
}

/** Every chat kept for this notebook. */
export function ChatList({ doc, onClose }: { doc: string; onClose: () => void }) {
  const chats = useAgentStore((s) => s.chats[doc])
  const open = useAgentStore((s) => s.chatIds[doc])
  const locked = useAgentStore((s) => s.running?.notebookId === doc)
  const [query, setQuery] = useState('')
  const shown = findChats(chats ?? [], query)
  const store = useAgentStore.getState

  const rename = async (c: ChatInfo): Promise<void> => {
    const title = await useUiStore.getState().prompt({ title: 'Rename this chat', label: 'Name', value: c.title, action: 'Rename' })
    if (title?.trim() && title.trim() !== c.title) await store().renameChat(doc, c.id, title.trim().slice(0, 200))
  }
  const remove = async (c: ChatInfo): Promise<void> => {
    const answer = await useUiStore.getState().ask({
      title: `Delete "${c.title}"?`,
      body: 'The chat cannot be brought back. What agents changed in the notebook stays.',
      actions: [{ label: 'Delete', value: 'yes', danger: true }]
    })
    if (answer === 'yes') await store().deleteChat(doc, c.id)
  }

  return (
    <div
      className="chat-list chats"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
    >
      {(chats?.length ?? 0) >= SEARCH_FROM && (
        <input className="input" type="search" aria-label="Find a chat" placeholder="Find a chat" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {locked && <p className="meta" role="status">An agent is working here. Stop it to open another chat.</p>}
      {shown.length === 0 ? (
        <p className="meta">{query.trim() ? `No chat matches "${query.trim()}".` : 'No chats yet. What you ask an agent is kept here.'}</p>
      ) : (
        <ul className="chat-rows" aria-label="Chats">
          {shown.map((c) => (
            <li key={c.id} className="chat-row">
              <ChatRow chat={c} current={c.id === open} locked={locked} onOpen={() => void store().openChat(doc, c.id).then(onClose)} />
              <Menu.Root modal={false}>
                <Menu.Trigger className="icon" aria-label={`Actions for ${c.title}`}><DotsIcon /></Menu.Trigger>
                <Menu.Portal>
                  <Menu.Content className="menu" align="end" sideOffset={4} loop>
                    <Item onSelect={() => void rename(c)}>Rename</Item>
                    <Line />
                    <Item disabled={locked && c.id === open} onSelect={() => void remove(c)}>Delete</Item>
                  </Menu.Content>
                </Menu.Portal>
              </Menu.Root>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
