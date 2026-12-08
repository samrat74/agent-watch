import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'agent-watch',
  component: 'Pane',
  requestId: 'agent-watch',
  props: {
    title: 'Agent Watch',
    isFocused: false,
    bodyColumns: 64,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const NOW = Date.parse('2026-12-08T12:00:00Z')

function agent(over: Record<string, unknown>) {
  return {
    id: 'a1',
    description: 'Scan auth module for token leaks',
    type: 'general-purpose',
    name: 'security-review',
    status: 'running',
    kind: 'local_agent',
    taskStatus: 'running',
    label: 'Reading session.ts',
    startTime: NOW - 134_000,
    cwd: '/',
    model: 'claude-sonnet-5-5',
    contextWindowSize: 200_000,
    tokenCount: 124_600,
    tokenSamples: [2, 4, 8, 16, 32, 64, 100, 124],
    usage: [{ model: 'claude-sonnet-5-5', input_tokens: 104_100, output_tokens: 20_500, cache_read_input_tokens: 68_000, cache_creation_input_tokens: 0 }],
    cost: { usd: 0.418 },
    hasRow: true,
    ...over,
  }
}

const AGENTS = [
  agent({}),
  agent({
    id: 'a2',
    name: 'Explore',
    description: 'Find every call to parseConfig()',
    model: 'qwen/qwen3-coder',
    tokenCount: 41_200,
    usage: [{ model: 'qwen/qwen3-coder', input_tokens: 36_000, output_tokens: 5_200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }],
    cost: { usd: 0.5, hasUnknownPrice: true },
    startTime: NOW - 48_000,
  }),
]

const PRICES = {
  data: [{ id: 'qwen/qwen3-coder', pricing: { prompt: '0.0000003', completion: '0.0000012' } }],
}

function engine(on: On, toasts: string[], sessionUsd: number, agents = AGENTS, withOpencode = false) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, { HOME: '/home/u' })
  on('command.register', () => ({ value: { command: 'agent-watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/t/session-1.jsonl' } as never }))
  on('http.fetch', (_, e) =>
    e.url.includes('/models')
      ? { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(PRICES) } }
      : { value: { status: 401, ok: false, headers: {}, text: '' } },
  )
  const OC = '/home/u/.local/share/opencode/storage/message'
  on('fs.stat', (_, e) =>
    withOpencode && e.path === OC
      ? { value: { kind: 'dir', size: 0, mtimeMs: NOW, isLink: false } as never }
      : { deny: 'not found' },
  )
  on('fs.list', (_, e) => ({
    value: (e.path === OC
      ? [{ name: 'ses_1', kind: 'dir', size: 0, mtimeMs: NOW, isLink: false }]
      : [{ name: 'msg_1.json', kind: 'file', size: 300, mtimeMs: NOW, isLink: false }]) as never,
  }))
  on('fs.read', () => ({
    value: JSON.stringify({
      role: 'assistant', providerID: 'openrouter', modelID: 'qwen/qwen3-coder', cost: 0, time: { created: NOW },
      tokens: { input: 100_000, output: 10_000, reasoning: 0, cache: { read: 0, write: 0 } },
    }) as never,
  }))
  on('process.run', () => ({ value: { exitCode: 127, stdout: '', stderr: 'not found' } as never }))
  on('agent.list', () => ({ value: agents as never }))
  on('session.usage', () => ({ value: { cost: { usd: sessionUsd } } as never }))
  on('ui.toast', (_, e) => {
    if (typeof e.text === 'string') toasts.push(e.text)
    return { value: undefined } as never
  })
  on('ui.notify', () => ({ value: { isSent: true, channel: 'test' } as never }))
  on('ui.status', () => ({ value: undefined }) as never)
  return clock
}

test('the pane shows each agent with provider, status and cost, on every surface', async ($, on) => {
  const toasts: string[] = []
  const clock = engine(on, toasts, 1.2)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3000)

  for (const surface of ['desktop', 'terminal', 'mobile', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /security-review/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\[ANTHROPIC\]/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\[OPENROUTER\]/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /RUNNING/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /~\$0\.418/ })).toBeDefined()
    await ui.unmount()
  }
})

test('an OpenRouter agent is priced from OpenRouter, not from /cost', async ($, on) => {
  const clock = engine(on, [], 1.2)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // 36,000 x $0.30/M + 5,200 x $1.20/M = $0.01704, not the $0.500 /cost gave.
  expect(await ui.find({ type: 'Text', text: /~\$0\.017/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /~\$0\.500/ })).toBeUndefined()
  await ui.unmount()
})

test('spend at 80% of the daily budget raises one alert', { options: { dailyBudgetUsd: 1 } }, async ($, on) => {
  const toasts: string[] = []
  // /cost says $1.30; its agents' part is $0.918, so the main thread is $0.382.
  // Subagents repriced: $0.418 + $0.017. Total $0.817: 81.7% of $1.
  const clock = engine(on, toasts, 1.3)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3000)
  await clock.advance(3000)
  const budget = toasts.filter(t => /budget/.test(t))
  expect(budget.length).toBe(1)
  expect(budget[0]).toMatch(/of your \$1\.000 budget/)
})

test('a subagent at 80% of its context window raises one alert', async ($, on) => {
  const toasts: string[] = []
  const full = [agent({ tokenCount: 170_000 }), agent({ id: 'a2', name: 'Explore' })]
  const clock = engine(on, toasts, 0.1, full)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3000)
  await clock.advance(3000)
  // security-review holds 170,000 of 200,000 tokens (85%); Explore 62%.
  const ctx = toasts.filter(t => /context window/.test(t))
  expect(ctx).toEqual(['security-review has used 85% of its context window.'])
})

test('the scheme command changes the colour scheme and the widget is a glance', async ($, on) => {
  const clock = engine(on, [], 0.2)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3000)
  const ran = await $.command.run({ command: 'agent-watch', args: 'scheme amber' } as never)
  expect((ran as { text?: string }).text).toMatch(/Amber CRT/)

  const dock = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const scheme = await dock.find({ type: 'Button', key: 'scheme' })
  expect(scheme?.props.label).toBe('Scheme: Amber CRT')
  await dock.unmount()

  const widget = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' })
  expect(await widget.find({ type: 'Text', text: /AGENTS 2\/2/ })).toBeDefined()
  await widget.unmount()
})

test('a value an earlier version stored is declined', async ($, on) => {
  on('state.get', () => ({ value: { value: { tab: 'agents' }, version: 1 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Reading agents/ })).toBeDefined()
  await ui.unmount()
})

test('opencode usage is read from its storage folder and priced when it says $0', async ($, on) => {
  const clock = engine(on, [], 0.2, AGENTS, true)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(3000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-providers' })
  // 100,000 x $0.30/M + 10,000 x $1.20/M = $0.042
  expect(await ui.find({ type: 'Text', text: /~\$0\.042 · 100\.0k in · 10\.0k out · 1 replies/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /storage\/message/ })).toBeDefined()
  await ui.unmount()
})
