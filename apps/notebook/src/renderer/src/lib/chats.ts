import { titleOfChat, type AgentTurn, type ChatInfo } from '@shared/agent'
import { AGENT_NAMES } from './agents'

export const chatTitle = (turns: AgentTurn[]): string => titleOfChat(turns)

/** Every word must be in the name, or in the agent's. */
export function findChats(chats: ChatInfo[], query: string): ChatInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return chats.filter((c) => words.every((w) => `${c.title} ${AGENT_NAMES[c.agentId]}`.toLowerCase().includes(w)))
}
