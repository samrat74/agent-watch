import type { EngineInterface } from 'claude-code'

import type { ModelSpend, OpencodeDay, Provider } from '../types'

// ---------- OpenRouter prices ----------

/** USD per token, as OpenRouter's public model list gives them. */
export type Price = { input: number; output: number; cacheRead: number; cacheWrite: number }
export type PriceTable = { at: number; byId: Map<string, Price> }

const MODELS_URL = 'https://openrouter.ai/api/v1/models'
const CREDITS_URL = 'https://openrouter.ai/api/v1/credits'

function num(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Reads OpenRouter's public price list. No key is sent. */
export async function fetchPrices($: EngineInterface): Promise<PriceTable | null> {
  try {
    const res = await $.http.fetch(MODELS_URL, { timeoutMs: 20_000 })
    if (!res.ok) return null
    const body = JSON.parse(res.text) as { data?: { id?: string; pricing?: Record<string, unknown> }[] }
    const byId = new Map<string, Price>()
    for (const m of body.data ?? []) {
      if (!m.id || !m.pricing) continue
      const input = num(m.pricing.prompt)
      const output = num(m.pricing.completion)
      byId.set(m.id, {
        input,
        output,
        cacheRead: num(m.pricing.input_cache_read) || input,
        cacheWrite: num(m.pricing.input_cache_write) || input,
      })
    }
    return byId.size > 0 ? { at: Date.now(), byId } : null
  } catch {
    return null
  }
}

/** Remaining OpenRouter credit in USD. Needs the person's key; null without one. */
export async function fetchCredit($: EngineInterface, key: string): Promise<number | null> {
  if (!key) return null
  try {
    const res = await $.http.fetch(CREDITS_URL, {
      headers: { Authorization: `Bearer ${key}` },
      timeoutMs: 15_000,
    })
    if (!res.ok) return null
    const body = JSON.parse(res.text) as { data?: { total_credits?: number; total_usage?: number } }
    const total = num(body.data?.total_credits)
    const used = num(body.data?.total_usage)
    return Math.max(0, total - used)
  } catch {
    return null
  }
}

/**
 * Finds a model's price. Tries the exact id, then `vendor/model` forms that
 * Claude Code and opencode write for the same model.
 */
export function findPrice(table: PriceTable | null, model: string, providerHint?: string): Price | null {
  if (!table || !model) return null
  const tries = [model]
  if (providerHint && !model.includes('/')) tries.push(`${providerHint}/${model}`)
  if (model.startsWith('openrouter/')) tries.push(model.slice('openrouter/'.length))
  if (/^claude-/.test(model)) {
    // claude-sonnet-5-5 -> anthropic/claude-sonnet-5.5
    tries.push(`anthropic/${model}`, `anthropic/${model.replace(/-(\d+)-(\d+)(?=$|-)/, '-$1.$2')}`)
  }
  for (const id of tries) {
    const hit = table.byId.get(id)
    if (hit) return hit
  }
  return null
}

export function priceUsage(p: Price, input: number, output: number, cacheRead: number, cacheWrite: number): number {
  return input * p.input + output * p.output + cacheRead * p.cacheRead + cacheWrite * p.cacheWrite
}

/** Which provider served a Claude Code agent. */
export function providerOf(model: string, viaOpenRouter: boolean): Provider {
  if (viaOpenRouter || model.includes('/')) return 'openrouter'
  if (/^claude|^anthropic/i.test(model)) return 'anthropic'
  return model ? 'other' : 'anthropic'
}

// ---------- opencode ----------

type OcMessage = {
  role?: string
  modelID?: string
  providerID?: string
  cost?: number
  time?: { created?: number }
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }
}

const fileCache = new Map<string, { mtime: number; msg: OcMessage | null }>()
const MAX_READS = 400

function join(...parts: string[]): string {
  return parts.join('/').replace(/\\/g, '/').replace(/\/+/g, '/')
}

async function exists($: EngineInterface, path: string): Promise<boolean> {
  try {
    await $.fs.stat(path)
    return true
  } catch {
    return false
  }
}

/** The places opencode keeps its data, on Linux, macOS and Windows. */
async function dataDirs($: EngineInterface): Promise<string[]> {
  const [xdg = '', home = '', appData = '', localAppData = '', profile = ''] = await Promise.all([
    $.env.get('XDG_DATA_HOME'),
    $.env.get('HOME'),
    $.env.get('APPDATA'),
    $.env.get('LOCALAPPDATA'),
    $.env.get('USERPROFILE'),
  ])
  const dirs = [
    xdg && join(xdg, 'opencode'),
    home && join(home, '.local/share/opencode'),
    profile && join(profile, '.local/share/opencode'),
    appData && join(appData, 'opencode'),
    localAppData && join(localAppData, 'opencode'),
  ].filter((d): d is string => Boolean(d))
  return [...new Set(dirs)]
}

function add(day: OpencodeDay, m: OcMessage, prices: PriceTable | null) {
  const t = m.tokens ?? {}
  const input = t.input ?? 0
  const output = (t.output ?? 0) + (t.reasoning ?? 0)
  const cacheRead = t.cache?.read ?? 0
  const cacheWrite = t.cache?.write ?? 0
  let cost = typeof m.cost === 'number' ? m.cost : 0
  const model = `${m.providerID ?? '?'}/${m.modelID ?? '?'}`
  if (cost === 0 && input + output > 0) {
    // opencode can record cost 0; price it from OpenRouter's list instead.
    const p = findPrice(prices, m.modelID ?? '', m.providerID)
    if (p) cost = priceUsage(p, input, output, cacheRead, cacheWrite)
  }
  day.usd += cost
  day.inTok += input + cacheRead + cacheWrite
  day.outTok += output
  day.messages += 1
  const row = day.byModel.find(r => r.model === model)
  if (row) {
    row.usd += cost
    row.tokens += input + output
  } else {
    day.byModel.push({ model, usd: cost, tokens: input + output })
  }
}

function emptyDay(source: string, note: string): OpencodeDay {
  return { isFound: false, source, usd: 0, inTok: 0, outTok: 0, messages: 0, byModel: [], note }
}

/** Reads the JSON message files of opencode's storage folder. */
async function fromJsonStorage($: EngineInterface, dir: string, since: number, prices: PriceTable | null): Promise<OpencodeDay | null> {
  const root = join(dir, 'storage/message')
  if (!(await exists($, root))) return null
  const day = emptyDay('storage/message (JSON files)', '')
  day.isFound = true
  let reads = 0
  const sessions = (await $.fs.list(root)).filter(e => e.kind === 'dir' && e.mtimeMs >= since)
  for (const s of sessions) {
    const files = (await $.fs.list(join(root, s.name))).filter(f => f.kind === 'file' && f.name.endsWith('.json') && f.mtimeMs >= since)
    for (const f of files) {
      const path = join(root, s.name, f.name)
      let hit = fileCache.get(path)
      if (!hit || hit.mtime !== f.mtimeMs) {
        if (reads >= MAX_READS) {
          day.note = 'Read limit reached; the total can be low. It catches up on the next scan.'
          continue
        }
        reads += 1
        let msg: OcMessage | null = null
        try {
          msg = JSON.parse(await $.fs.read(path)) as OcMessage
        } catch {
          msg = null
        }
        hit = { mtime: f.mtimeMs, msg }
        fileCache.set(path, hit)
      }
      const m = hit.msg
      if (m?.role === 'assistant' && (m.time?.created ?? f.mtimeMs) >= since) add(day, m, prices)
    }
  }
  return day
}

/** Reads opencode's SQLite database with the sqlite3 tool, if both exist. */
async function fromSqlite($: EngineInterface, dir: string, since: number, prices: PriceTable | null): Promise<OpencodeDay | null> {
  const db = join(dir, 'opencode.db')
  if (!(await exists($, db))) return null
  const sql =
    "SELECT data FROM message WHERE json_extract(data,'$.role')='assistant' " +
    `AND json_extract(data,'$.time.created') >= ${Math.floor(since)};`
  try {
    const run = await $.process.run(['sqlite3', '-readonly', '-json', db, sql], { timeoutMs: 15_000 })
    if (run.exitCode !== 0) return emptyDay('opencode.db', 'Found opencode.db, but sqlite3 could not read it. Install sqlite3, or the schema changed.')
    const rows = run.stdout.trim() ? (JSON.parse(run.stdout) as { data: string }[]) : []
    const day = emptyDay('opencode.db (SQLite)', '')
    day.isFound = true
    for (const r of rows) {
      try {
        add(day, JSON.parse(r.data) as OcMessage, prices)
      } catch {
        // skip a row that is not JSON
      }
    }
    return day
  } catch {
    return emptyDay('opencode.db', 'Found opencode.db, but the sqlite3 tool is not installed.')
  }
}

/** Last resort: the `opencode stats` command's total cost line. */
async function fromStatsCommand($: EngineInterface): Promise<OpencodeDay | null> {
  try {
    const run = await $.process.run(['opencode', 'stats', '--days', '1'], { timeoutMs: 20_000 })
    if (run.exitCode !== 0) return null
    const line = run.stdout.split('\n').find(l => /cost/i.test(l) && /\$\s*\d/.test(l))
    const match = line?.match(/\$\s*([\d,]+\.?\d*)/)
    if (!match) return null
    const day = emptyDay('opencode stats --days 1', 'Total only: no per-model rows from this source.')
    day.isFound = true
    day.usd = Number((match[1] ?? '0').replace(/,/g, ''))
    return day
  } catch {
    return null
  }
}

/** Today's opencode usage, from whichever source this machine has. */
export async function readOpencodeDay($: EngineInterface, since: number, prices: PriceTable | null): Promise<OpencodeDay> {
  let partial: OpencodeDay | null = null
  for (const dir of await dataDirs($)) {
    const json = await fromJsonStorage($, dir, since, prices)
    if (json) return json
    const sqlite = await fromSqlite($, dir, since, prices)
    if (sqlite?.isFound) return sqlite
    partial = partial ?? sqlite
  }
  const stats = await fromStatsCommand($)
  if (stats) return stats
  return partial ?? emptyDay('none', 'opencode data was not found on this computer.')
}
