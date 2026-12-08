import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register } from 'claude-code'

import type { AgentRow, Content, ContentLine, OpencodeDay, Provider, SchemeName, Snapshot, Tab, View } from '../types'
import * as fmt from './format'
import { fetchCredit, fetchPrices, findPrice, priceUsage, providerOf, readOpencodeDay } from './providers'
import type { PriceTable } from './providers'
import { isSchemeName, SCHEME_NAMES, SCHEMES } from './schemes'
import type { Scheme } from './schemes'

const PLUGIN = 'agent-watch'
const PANE = 'agent-watch'
const TICK_MS = 3000
const OPENCODE_MS = 60_000
const PRICES_MS = 60 * 60_000

// Change a shape tag when its value's fields change: an older stored value is then declined.
const snapAtom = atom({ plugin: 'agent-watch', key: 'snap' } as const, null as Snapshot | null, { shape: 'snap-1' })
const viewAtom = atom({ plugin: 'agent-watch', key: 'view' } as const, { tab: 'agents', selected: null, scheme: 'neon' } as View, {
  shape: 'view-1',
})
const contentAtom = atom({ plugin: 'agent-watch', key: 'content' } as const, { agentId: null, lines: [], note: '' } as Content, {
  shape: 'content-1',
})

const PROVIDER_LABEL: Record<Provider, string> = {
  anthropic: 'ANTHROPIC',
  openrouter: 'OPENROUTER',
  opencode: 'OPENCODE',
  other: 'OTHER',
}

const STATUS: Record<string, { glyph: string; word: string; tone: 'run' | 'warn' | 'good' | 'bad' | 'dim' }> = {
  pending: { glyph: '○', word: 'STARTING', tone: 'dim' },
  running: { glyph: '●', word: 'RUNNING', tone: 'run' },
  waiting: { glyph: '◐', word: 'NEEDS YOU', tone: 'warn' },
  idle: { glyph: '◌', word: 'IDLE', tone: 'dim' },
  completed: { glyph: '■', word: 'DONE', tone: 'good' },
  failed: { glyph: '×', word: 'FAILED', tone: 'bad' },
  killed: { glyph: '×', word: 'STOPPED', tone: 'bad' },
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'agents', label: 'Agents' },
  { id: 'content', label: 'Content' },
  { id: 'costs', label: 'Costs' },
  { id: 'providers', label: 'Providers' },
]

function toneColor(s: Scheme, tone: string): string {
  return tone === 'run' ? s.accent : tone === 'warn' ? s.warn : tone === 'good' ? s.good : tone === 'bad' ? s.bad : s.dim
}

function providerColor(s: Scheme, p: Provider): string {
  return s[p]
}

function summarizeInput(input: Record<string, unknown>): string {
  for (const k of ['file_path', 'path', 'pattern', 'command', 'url', 'query', 'description', 'prompt']) {
    const v = input[k]
    if (typeof v === 'string' && v) return v
  }
  return ''
}

// Module state: starts over on each reload, which is fine for caches.
const st = {
  budgetUsd: 10,
  alertPct: 80,
  defaultScheme: 'neon' as SchemeName,
  configKey: '',
  prices: null as PriceTable | null,
  credit: null as number | null,
  opencode: null as OpencodeDay | null,
  sessionKey: '',
  columns: 64,
  lastLedgerUsd: -1,
  alertedAgents: new Set<string>(),
  isTicking: false,
}

async function scheme($: EngineInterface): Promise<Scheme> {
  return SCHEMES[(await read($, viewAtom)).scheme]
}

async function openPane($: EngineInterface, placement?: 'full' | 'widget') {
  const s = await scheme($)
  return $.ui.open({ id: PANE, title: 'Agent Watch', backgroundColor: s.bg, columns: st.columns, ...(placement ? { placement } : {}) })
}

async function setScheme($: EngineInterface, name: SchemeName) {
  await update($, viewAtom, v => ({ ...v, scheme: name }))
  await $.store.set('scheme', name)
  await openPane($)
}

async function refreshPrices($: EngineInterface) {
  const table = await fetchPrices($)
  if (table) st.prices = table
  const key = st.configKey || (await $.env.get('OPENROUTER_API_KEY')) || ''
  st.credit = await fetchCredit($, key)
}

async function refreshOpencode($: EngineInterface) {
  try {
    st.opencode = await readOpencodeDay($, fmt.startOfDay(await $.clock.now()), st.prices)
  } catch (error) {
    st.opencode = { isFound: false, source: 'error', usd: 0, inTok: 0, outTok: 0, messages: 0, byModel: [], note: String(error).slice(0, 120) }
  }
}

function toRow(a: AgentInfo, viaOpenRouter: boolean): AgentRow {
  const model = a.model ?? a.usage?.[a.usage.length - 1]?.model ?? ''
  const provider = providerOf(model, viaOpenRouter)
  let inTok = 0
  let outTok = 0
  let cacheTok = 0
  let repriced = 0
  let isPriced = provider === 'openrouter' && (a.usage?.length ?? 0) > 0
  let priceIn: number | null = null
  let priceOut: number | null = null
  for (const u of a.usage ?? []) {
    inTok += u.input_tokens
    outTok += u.output_tokens
    cacheTok += u.cache_read_input_tokens + u.cache_creation_input_tokens
    const p = findPrice(st.prices, u.model, provider === 'openrouter' ? undefined : 'anthropic')
    if (p) {
      priceIn = p.input * 1e6
      priceOut = p.output * 1e6
      repriced += priceUsage(p, u.input_tokens, u.output_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens)
    } else {
      isPriced = false
    }
  }
  // A gateway can answer on another model than /cost priced, so OpenRouter
  // agents are priced from OpenRouter's own list when every model is known.
  const usd = isPriced ? repriced : (a.cost?.usd ?? repriced)
  const ctxPct = a.contextWindowSize ? Math.min(100, (a.tokenCount / a.contextWindowSize) * 100) : null
  return {
    id: a.id,
    name: a.name ?? a.type,
    task: a.description,
    label: a.label,
    provider,
    model,
    status: a.status,
    ctxPct,
    tokens: a.tokenCount,
    samples: [...a.tokenSamples],
    inTok,
    outTok,
    cacheTok,
    usd,
    priceIn,
    priceOut,
    hasUnknownPrice: !isPriced && Boolean(a.cost?.hasUnknownPrice),
    startedAt: a.startTime,
  }
}

async function dayTotal($: EngineInterface, date: string, sessionUsd: number): Promise<number> {
  const key = `day:${date}`
  const ledger = ((await $.store.get(key)) ?? {}) as Record<string, number>
  if (st.sessionKey && Math.abs(sessionUsd - st.lastLedgerUsd) >= 0.001) {
    ledger[st.sessionKey] = sessionUsd
    await $.store.set(key, ledger)
    st.lastLedgerUsd = sessionUsd
  }
  return Object.values(ledger).reduce((n, v) => n + (Number(v) || 0), 0)
}

async function alertOnce($: EngineInterface, key: string, text: string) {
  if (await $.store.get(key)) return
  await $.store.set(key, true)
  $.ui.toast(text)
  void $.ui.notify(text, { title: 'Agent Watch' }).catch(() => undefined)
}

async function refreshContent($: EngineInterface, view: View, rows: AgentRow[]) {
  const id = view.selected ?? rows.find(r => r.status === 'running')?.id ?? rows[0]?.id ?? null
  if (!id) {
    await update($, contentAtom, () => ({ agentId: null, lines: [], note: 'No subagent to show yet.' }))
    return
  }
  const got = await $.session.messages({ agentId: id, last: 14 })
  if (!Array.isArray(got)) {
    await update($, contentAtom, () => ({ agentId: id, lines: [], note: `Cannot read this agent: ${got.deny}` }))
    return
  }
  const lines: ContentLine[] = []
  for (const m of got) {
    if (m.role === 'user') {
      if (m.text.trim()) lines.push({ kind: 'user', text: fmt.cut(m.text, 400) })
      continue
    }
    for (const t of m.toolUses) lines.push({ kind: 'tool', text: `${t.tool}  ${fmt.cut(summarizeInput(t.input), 160)}` })
    if (m.text.trim()) lines.push({ kind: 'text', text: fmt.cut(m.text, 600) })
  }
  await update($, contentAtom, () => ({ agentId: id, lines: lines.slice(-24), note: '' }))
}

async function tick($: EngineInterface) {
  if (st.isTicking) return
  st.isTicking = true
  try {
    const now = await $.clock.now()
    const baseUrl = (await $.env.get('ANTHROPIC_BASE_URL')) ?? ''
    const viaOpenRouter = /openrouter\.ai/i.test(baseUrl)
    const [list, usage] = await Promise.all([$.agent.list(), $.session.usage()])
    const rows = list.map(a => toRow(a, viaOpenRouter)).sort((a, b) => b.startedAt - a.startedAt)
    const ledgerAgents = list.reduce((n, a) => n + (a.cost?.usd ?? 0), 0)
    const mainUsd = Math.max(0, (usage.cost?.usd ?? 0) - ledgerAgents)
    const subagentUsd = rows.reduce((n, r) => n + r.usd, 0)
    const sessionUsd = mainUsd + subagentUsd
    const date = fmt.today(now)
    const claudeDay = await dayTotal($, date, sessionUsd)
    const dayUsd = claudeDay + (st.opencode?.usd ?? 0)

    const snap: Snapshot = {
      at: now,
      agents: rows,
      sessionUsd,
      subagentUsd,
      dayUsd,
      budgetUsd: st.budgetUsd,
      alertPct: st.alertPct,
      opencode: st.opencode,
      priceCount: st.prices?.byId.size ?? 0,
      priceAt: st.prices?.at ?? 0,
      viaOpenRouter,
      creditLeft: st.credit,
    }
    await update($, snapAtom, () => snap)

    // Alerts: the day's budget, and each subagent's context window.
    if (st.budgetUsd > 0) {
      const pct = (dayUsd / st.budgetUsd) * 100
      for (const level of [st.alertPct, 100]) {
        if (pct >= level) {
          await alertOnce(
            $,
            `alert:${date}:${level}`,
            `Estimated spend today is ${fmt.usd(dayUsd)}: ${Math.round(pct)}% of your ${fmt.usd(st.budgetUsd)} budget.`,
          )
        }
      }
    }
    for (const r of rows) {
      if (r.ctxPct !== null && r.ctxPct >= st.alertPct && r.status === 'running' && !st.alertedAgents.has(r.id)) {
        st.alertedAgents.add(r.id)
        $.ui.toast(`${r.name} has used ${Math.round(r.ctxPct)}% of its context window.`)
      }
    }

    const active = rows.filter(r => r.status === 'running' || r.status === 'waiting').length
    const dayPct = st.budgetUsd > 0 ? ` · day ${Math.round((dayUsd / st.budgetUsd) * 100)}%` : ''
    $.ui.status(rows.length ? `agents ${active}/${rows.length} · ~${fmt.usd(sessionUsd)}${dayPct}` : undefined)

    const view = await read($, viewAtom)
    if (view.tab === 'content') await refreshContent($, view, rows)
  } catch (error) {
    $.ui.log(`agent-watch: ${String(error).slice(0, 200)}`)
  } finally {
    st.isTicking = false
  }
}


export const register: Register = (on, options) => {
  st.budgetUsd = Math.max(0, Number(options.dailyBudgetUsd ?? 10) || 0)
  st.alertPct = Math.min(100, Math.max(1, Number(options.alertPercent ?? 80) || 80))
  st.defaultScheme = isSchemeName(options.scheme) ? options.scheme : 'neon'
  st.configKey = typeof options.openrouterKey === 'string' ? options.openrouterKey : ''

  // ---------- lifecycle ----------

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agent-watch',
      description: 'Agent Watch pane: open | full | widget | wide | narrow | scheme <name> | close',
    })
    const stored = await $.store.get('scheme')
    const name: SchemeName = isSchemeName(stored) ? stored : st.defaultScheme
    await update($, viewAtom, v => ({ ...v, scheme: name }))
    const storedCols = Number(await $.store.get('columns'))
    if (storedCols >= 24) st.columns = storedCols
    st.sessionKey = (await $.session.info()).transcriptPath

    $.clock.every(TICK_MS, () => void tick($))
    $.clock.every(OPENCODE_MS, () => void refreshOpencode($))
    $.clock.every(PRICES_MS, () => void refreshPrices($))
    void refreshPrices($).then(() => refreshOpencode($)).then(() => tick($))

    // Open unasked only where it will sit beside the chat, not over the terminal.
    if (e.surface === 'desktop' || e.surface === 'mobile') void openPane($)

    return next(e)
  })

  on('command.run', { command: 'agent-watch' }, async ($, e) => {
    const [word = 'open', arg = ''] = e.args.trim().split(/\s+/)
    switch (word) {
      case 'full':
        await openPane($, 'full')
        return { text: 'Agent Watch fills the window. Press Esc to go back.' }
      case 'widget':
        await openPane($, 'widget')
        return { text: 'Agent Watch is a small widget now.' }
      case 'wide':
      case 'narrow':
        st.columns = Math.max(24, Math.min(140, st.columns + (word === 'wide' ? 12 : -12)))
        await $.store.set('columns', st.columns)
        await openPane($)
        return { text: `Agent Watch asks for ${st.columns} columns. In the desktop app, drag the pane's edge to resize it.` }
      case 'scheme': {
        if (!isSchemeName(arg)) return { text: `Schemes: ${SCHEME_NAMES.join(', ')}` }
        await setScheme($, arg)
        return { text: `Colour scheme: ${SCHEMES[arg].label}.` }
      }
      case 'close':
        await $.ui.close({ id: PANE })
        return { text: 'Agent Watch closed. Run /agent-watch to open it again.' }
      default:
        await openPane($)
        return { text: 'Agent Watch is open. Drag its edge to resize it.' }
    }
  })

  // ---------- drawing ----------

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Progress } = $.ui.resolve(e)
    const snap = await read($, snapAtom)
    const view = await read($, viewAtom)
    const s = SCHEMES[view.scheme]
    const width = Math.max(24, e.props.bodyColumns)
    const isNarrow = width < 52

    const setTab = (tab: Tab) => update($, viewAtom, v => ({ ...v, tab }))
    const cycleScheme = () => {
      const i = SCHEME_NAMES.indexOf(view.scheme)
      return setScheme($, SCHEME_NAMES[(i + 1) % SCHEME_NAMES.length] ?? 'neon')
    }

    if (!snap) {
      return (
        <Box flexDirection="column" padding={1}>
          <Text color={s.accent} bold>AGENT WATCH</Text>
          <Text color={s.dim}>Reading agents and st.prices…</Text>
        </Box>
      )
    }

    const active = snap.agents.filter(r => r.status === 'running' || r.status === 'waiting')
    const dayPct = snap.budgetUsd > 0 ? (snap.dayUsd / snap.budgetUsd) * 100 : 0
    const dayColor = dayPct >= 100 ? s.bad : dayPct >= snap.alertPct ? s.warn : s.good

    // ---- widget: a glance ----
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column" paddingX={1}>
          <Box justifyContent="space-between">
            <Text color={s.accent} bold>AGENTS {active.length}/{snap.agents.length}</Text>
            <Text color={s.cost} bold>~{fmt.usd(snap.sessionUsd)}</Text>
          </Box>
          {active.slice(0, 3).map(r => (
            <Box key={`w-${r.id}`} justifyContent="space-between">
              <Text color={toneColor(s, STATUS[r.status]?.tone ?? 'dim')}>
                {STATUS[r.status]?.glyph ?? '·'} {fmt.cut(r.name, 22)}
              </Text>
              <Text color={s.text}>{r.ctxPct === null ? '' : `${Math.round(r.ctxPct)}%`}</Text>
            </Box>
          ))}
          {snap.budgetUsd > 0 && (
            <Progress label="Day budget" value={Math.min(snap.dayUsd, snap.budgetUsd)} max={snap.budgetUsd} color={dayColor}
              valueText={`${fmt.usd(snap.dayUsd)} of ${fmt.usd(snap.budgetUsd)}`} />
          )}
        </Box>
      )
    }

    const kpi = (label: string, value: string, color: string) => (
      <Box key={`k-${label}`} flexDirection="column" borderStyle="round" borderColor={s.border} paddingX={1} flexGrow={1}>
        <Text color={s.dim}>{label}</Text>
        <Text color={color} bold>{value}</Text>
      </Box>
    )

    const header = (
      <Box flexDirection="column">
        <Box justifyContent="space-between" flexWrap="wrap">
          <Text color={s.accent} bold>AGENT WATCH</Text>
          <Box gap={1}>
            <Button key="full" label="Full" onPress={() => openPane($, 'full')} />
            <Button key="widget" label="Widget" onPress={() => openPane($, 'widget')} />
            <Button key="scheme" label={`Scheme: ${s.label}`} onPress={cycleScheme} />
          </Box>
        </Box>
        <Box gap={1} flexWrap="wrap">
          {TABS.map(t => (
            <Button key={`tab-${t.id}`} label={t.label} variant={view.tab === t.id ? 'primary' : 'secondary'} onPress={() => setTab(t.id)} />
          ))}
        </Box>
      </Box>
    )

    const kpis = (
      <Box gap={1} flexWrap="wrap">
        {kpi('ACTIVE', `${active.length} of ${snap.agents.length}`, s.text)}
        {kpi('TOKENS', fmt.tokens(snap.agents.reduce((n, r) => n + r.tokens, 0)), s.text)}
        {kpi('SESSION', `~${fmt.usd(snap.sessionUsd)}`, s.cost)}
        {snap.budgetUsd > 0 && kpi('TODAY', `${Math.round(dayPct)}%`, dayColor)}
      </Box>
    )

    const footer = (
      <Text color={s.dim}>
        ~ = estimate. Anthropic from /cost{snap.priceCount ? `, OpenRouter from its price list (${snap.priceCount} models)` : ''}
        {snap.opencode?.isFound ? ', opencode from its local data' : ''}.
      </Text>
    )

    let body
    if (view.tab === 'agents') body = agentsTab()
    else if (view.tab === 'content') body = await contentTab()
    else if (view.tab === 'costs') body = costsTab()
    else body = providersTab()

    return (
      <Box flexDirection="column" gap={1} paddingX={1}>
        {header}
        {kpis}
        <Box flexDirection="column" gap={1} overflowY="scroll" flexGrow={1}>
          {body}
        </Box>
        {footer}
      </Box>
    )

    // ---- tabs ----

    function agentCard(r: AgentRow) {
      const st = STATUS[r.status] ?? { glyph: '·', word: r.status.toUpperCase(), tone: 'dim' }
      const isSelected = view.selected === r.id
      const ctxColor = r.ctxPct !== null && r.ctxPct >= snap!.alertPct ? s.warn : s.accent
      const elapsed = (snap!.at - r.startedAt) || 0
      return (
        <Box key={`a-${r.id}`} flexDirection="column" borderStyle={isSelected ? 'bold' : 'round'}
          borderColor={isSelected ? s.accent : s.border} backgroundColor={s.card} paddingX={1}>
          <Box justifyContent="space-between" flexWrap="wrap">
            <Text>
              <Text color={s.text} bold>{fmt.cut(r.name, 28)}</Text>
              <Text color={providerColor(s, r.provider)} bold> [{PROVIDER_LABEL[r.provider]}]</Text>
            </Text>
            <Text>
              {!isNarrow && <Text color={providerColor(s, r.provider)}>{fmt.spark(r.samples, 12)} </Text>}
              <Text color={toneColor(s, st.tone)} bold>{st.glyph} {st.word}</Text>
            </Text>
          </Box>
          <Text color={s.dim}>{fmt.cut(r.task || r.label, width - 6)}</Text>
          {r.ctxPct !== null && (
            <Progress label="Context" value={r.ctxPct} max={100} color={ctxColor} valueText={`${Math.round(r.ctxPct)}%`} />
          )}
          <Box justifyContent="space-between" flexWrap="wrap">
            <Text color={s.dim}>
              {isNarrow ? '' : `${fmt.cut(r.model, 26)} · `}{fmt.tokens(r.tokens)} tok · {fmt.duration(elapsed)}
            </Text>
            <Box gap={1}>
              <Button key={`view-${r.id}`} label="Content" plain
                onPress={async () => {
                  await update($, viewAtom, v => ({ ...v, selected: r.id, tab: 'content' as Tab }))
                  await refreshContent($, { ...view, selected: r.id, tab: 'content' as Tab }, snap!.agents)
                }} />
              <Text color={s.cost} bold>~{fmt.usd(r.usd)}{r.hasUnknownPrice ? '?' : ''}</Text>
            </Box>
          </Box>
        </Box>
      )
    }

    function agentsTab() {
      if (snap!.agents.length === 0) {
        return <Text color={s.dim}>No subagents yet. They show here as soon as Claude starts one.</Text>
      }
      return <Box flexDirection="column" gap={1}>{snap!.agents.map(agentCard)}</Box>
    }

    async function contentTab() {
      const content = await read($, contentAtom)
      const r = snap!.agents.find(a => a.id === content.agentId)
      return (
        <Box flexDirection="column" gap={1}>
          <Box gap={1} flexWrap="wrap">
            {snap!.agents.slice(0, 8).map(a => (
              <Button key={`pick-${a.id}`} label={fmt.cut(a.name, 18)} variant={a.id === content.agentId ? 'primary' : 'secondary'}
                onPress={async () => {
                  await update($, viewAtom, v => ({ ...v, selected: a.id }))
                  await refreshContent($, { ...view, selected: a.id }, snap!.agents)
                }} />
            ))}
          </Box>
          {r && (
            <Box justifyContent="space-between" flexWrap="wrap">
              <Text color={s.accent} bold>LIVE CONTENT · {r.name}</Text>
              <Button key="transcript" label="Open full transcript" onPress={() => $.ui.view({ agentId: r.id })} />
            </Box>
          )}
          {content.note && <Text color={s.dim}>{content.note}</Text>}
          <Box flexDirection="column" borderStyle="round" borderColor={s.border} backgroundColor={s.card} paddingX={1}>
            {content.lines.length === 0 && !content.note && <Text color={s.dim}>Waiting for the first message…</Text>}
            {content.lines.map((l, i) =>
              l.kind === 'tool' ? (
                <Text key={`c-${i}`} mono>
                  <Text color={s.accent} bold>▸ </Text>
                  <Text color={s.text}>{l.text}</Text>
                </Text>
              ) : l.kind === 'user' ? (
                <Text key={`c-${i}`} color={s.dim}>task: {l.text}</Text>
              ) : (
                <Text key={`c-${i}`}>
                  <Text color={s.openrouter} bold>◆ </Text>
                  <Text color={s.text}>{l.text}</Text>
                </Text>
              ),
            )}
          </Box>
        </Box>
      )
    }

    function costsTab() {
      const rows = snap!.agents
      const head = `${fmt.pad('AGENT', 16)} ${fmt.pad('PROVIDER', 10)} ${fmt.pad('IN', 7, true)} ${fmt.pad('OUT', 7, true)} ${fmt.pad('CACHE', 7, true)} ${fmt.pad('$/M IN·OUT', 13, true)} ${fmt.pad('COST', 8, true)}`
      const byProvider = new Map<Provider, number>()
      for (const r of rows) byProvider.set(r.provider, (byProvider.get(r.provider) ?? 0) + r.usd)
      const main = Math.max(0, snap!.sessionUsd - snap!.subagentUsd)
      byProvider.set(snap!.viaOpenRouter ? 'openrouter' : 'anthropic', (byProvider.get(snap!.viaOpenRouter ? 'openrouter' : 'anthropic') ?? 0) + main)
      if (snap!.opencode?.isFound) byProvider.set('opencode', (byProvider.get('opencode') ?? 0) + snap!.opencode.usd)
      const total = [...byProvider.values()].reduce((n, v) => n + v, 0) || 1
      return (
        <Box flexDirection="column" gap={1}>
          <Text color={s.accent} bold>SUBAGENTS · USAGE AND ESTIMATED COST</Text>
          <Box flexDirection="column" overflowX="scroll" mono>
            <Text color={s.dim} mono>{head}</Text>
            {rows.map(r => (
              <Text key={`t-${r.id}`} mono>
                <Text color={r.status === 'failed' ? s.bad : s.text}>{fmt.pad(r.name, 16)} </Text>
                <Text color={providerColor(s, r.provider)}>{fmt.pad(PROVIDER_LABEL[r.provider], 10)} </Text>
                <Text color={s.text}>
                  {fmt.pad(fmt.tokens(r.inTok), 7, true)} {fmt.pad(fmt.tokens(r.outTok), 7, true)} {fmt.pad(fmt.tokens(r.cacheTok), 7, true)}{' '}
                  {fmt.pad(r.priceIn === null ? '—' : `${r.priceIn.toFixed(2)}·${(r.priceOut ?? 0).toFixed(2)}`, 13, true)}{' '}
                </Text>
                <Text color={s.cost} bold>{fmt.pad(fmt.usd(r.usd), 8, true)}</Text>
              </Text>
            ))}
            <Text mono>
              <Text color={s.dim}>{fmt.pad('Main conversation (not a subagent)', 16 + 1 + 10 + 1 + 7 * 3 + 3 + 13 + 1)}</Text>
              <Text color={s.cost} bold>{fmt.pad(fmt.usd(main), 8, true)}</Text>
            </Text>
          </Box>
          <Text color={s.accent} bold>COST BY PROVIDER</Text>
          {[...byProvider.entries()].map(([p, v]) => (
            <Progress key={`p-${p}`} label={PROVIDER_LABEL[p]} value={v} max={total} color={providerColor(s, p)} valueText={`~${fmt.usd(v)}`} />
          ))}
          {snap!.budgetUsd > 0 && (
            <Box flexDirection="column">
              <Text color={s.accent} bold>TODAY · ALL SESSIONS{snap!.opencode?.isFound ? ' + OPENCODE' : ''}</Text>
              <Progress label={`Budget (alert at ${snap!.alertPct}%)`} value={Math.min(snap!.dayUsd, snap!.budgetUsd)} max={snap!.budgetUsd}
                color={dayColor} valueText={`~${fmt.usd(snap!.dayUsd)} of ${fmt.usd(snap!.budgetUsd)}`} />
            </Box>
          )}
        </Box>
      )
    }

    function providersTab() {
      const oc = snap!.opencode
      const line = (label: string, value: string, color = s.text) => (
        <Text key={`l-${label}`}>
          <Text color={s.dim}>{fmt.pad(label, 14)}</Text>
          <Text color={color}>{value}</Text>
        </Text>
      )
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column" borderStyle="round" borderColor={s.anthropic} paddingX={1}>
            <Text color={s.anthropic} bold>ANTHROPIC</Text>
            {line('Source', 'Claude Code /cost record (estimate)')}
            {line('Route', snap!.viaOpenRouter ? 'through OpenRouter (ANTHROPIC_BASE_URL)' : 'direct')}
          </Box>
          <Box flexDirection="column" borderStyle="round" borderColor={s.openrouter} paddingX={1}>
            <Text color={s.openrouter} bold>OPENROUTER</Text>
            {line('Price list', snap!.priceCount ? `${snap!.priceCount} models, ${fmt.duration(snap!.at - snap!.priceAt)} old` : 'not loaded (no network?)',
              snap!.priceCount ? s.text : s.warn)}
            {line('Credit left', snap!.creditLeft === null ? 'add your key in /config to see it' : `$${snap!.creditLeft.toFixed(2)}`,
              snap!.creditLeft === null ? s.dim : s.cost)}
          </Box>
          <Box flexDirection="column" borderStyle="round" borderColor={s.opencode} paddingX={1}>
            <Text color={s.opencode} bold>OPENCODE</Text>
            {!oc && line('Status', 'scanning…', s.dim)}
            {oc && line('Source', oc.isFound ? oc.source : 'not found', oc.isFound ? s.text : s.warn)}
            {oc?.isFound && line('Today', `~${fmt.usd(oc.usd)} · ${fmt.tokens(oc.inTok)} in · ${fmt.tokens(oc.outTok)} out · ${oc.messages} replies`, s.cost)}
            {oc?.byModel
              .slice()
              .sort((a, b) => b.usd - a.usd)
              .slice(0, 6)
              .map(m => line(`  ${fmt.cut(m.model.split('/').pop() ?? m.model, 12)}`, `~${fmt.usd(m.usd)} · ${fmt.tokens(m.tokens)} tok`))}
            {oc?.note && <Text color={s.dim}>{oc.note}</Text>}
          </Box>
        </Box>
      )
    }
  })
}
