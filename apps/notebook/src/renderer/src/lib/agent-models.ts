import { create } from 'zustand'
import { MODEL_ID, type AgentId, type AgentModel } from '@shared/agent'

const KEY = 'tundra-agent-models'
type Choices = Partial<Record<AgentId, string>>

export function readChoices(): Choices {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(Object.entries(saved).filter(([, v]) => typeof v === 'string' && MODEL_ID.test(v)))
  } catch {
    return {}
  }
}

interface AgentModels {
  /** Agents without a choice use their own default. */
  choices: Choices
  /** What each CLI offers, once asked. */
  lists: Partial<Record<AgentId, AgentModel[] | 'asking' | 'failed'>>
}
export const useAgentModels = create<AgentModels>(() => ({ choices: readChoices(), lists: {} }))

export const chosenModel = (id: AgentId): string | null => useAgentModels.getState().choices[id] ?? null

export function chooseModel(id: AgentId, model: string | null): void {
  const { [id]: _, ...rest } = useAgentModels.getState().choices
  const choices: Choices = model === null ? rest : { ...rest, [id]: model }
  useAgentModels.setState({ choices })
  try {
    localStorage.setItem(KEY, JSON.stringify(choices))
  } catch {
    // The choice still holds until the window closes
  }
}

/** Asked when the menu opens, and again after a failure. */
export async function askModels(id: AgentId): Promise<void> {
  const now = useAgentModels.getState().lists[id]
  if (now && now !== 'failed') return
  const put = (list: AgentModel[] | 'asking' | 'failed'): void => useAgentModels.setState((s) => ({ lists: { ...s.lists, [id]: list } }))
  put('asking')
  put(await window.tundra.agentModels(id).catch(() => 'failed' as const))
}

export function modelLabel(model: string | null, list: AgentModel[] | undefined): string {
  return model === null ? 'Default model' : (list?.find((m) => m.id === model)?.name ?? model)
}
