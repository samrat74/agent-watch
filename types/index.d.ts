export type Provider = 'anthropic' | 'openrouter' | 'opencode' | 'other'
export type SchemeName = 'neon' | 'amber' | 'matrix' | 'frost' | 'paper' | 'contrast'
export type Tab = 'agents' | 'content' | 'costs' | 'providers'

export type AgentRow = {
  id: string
  name: string
  task: string
  label: string
  provider: Provider
  model: string
  status: string
  ctxPct: number | null
  tokens: number
  samples: number[]
  inTok: number
  outTok: number
  cacheTok: number
  usd: number
  priceIn: number | null
  priceOut: number | null
  hasUnknownPrice: boolean
  startedAt: number
}

export type ModelSpend = { model: string; usd: number; tokens: number }

export type OpencodeDay = {
  isFound: boolean
  source: string
  usd: number
  inTok: number
  outTok: number
  messages: number
  byModel: ModelSpend[]
  note: string
}

export type Snapshot = {
  at: number
  agents: AgentRow[]
  sessionUsd: number
  subagentUsd: number
  dayUsd: number
  budgetUsd: number
  alertPct: number
  opencode: OpencodeDay | null
  priceCount: number
  priceAt: number
  viaOpenRouter: boolean
  creditLeft: number | null
}

export type View = { tab: Tab; selected: string | null; scheme: SchemeName }

export type ContentLine = { kind: 'tool' | 'text' | 'user'; text: string }
export type Content = { agentId: string | null; lines: ContentLine[]; note: string }

declare module 'claude-code' {
  interface PluginState {
    'agent-watch': {
      snap: Shaped<Snapshot | null>
      view: Shaped<View>
      content: Shaped<Content>
    }
  }
}
