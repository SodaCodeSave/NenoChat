import { API_PREFIX } from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export interface AgentState {
  conversationId: string | null
  personaId: string
  configured: boolean
  providerId: string | null
  model: string | null
}

export const agentApi = {
  ensure: () => http.post<{ state: AgentState }>(p('/agent/ensure')),
  state: () => http.get<{ state: AgentState }>(p('/agent/state')),
  complete: (body: { providerId: string; model: string }) =>
    http.post<{ state: AgentState }>(p('/agent/complete'), body),
}
