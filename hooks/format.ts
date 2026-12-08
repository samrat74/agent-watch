const BARS = '▁▂▃▄▅▆▇█'

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(Math.round(n))
}

export function usd(n: number): string {
  if (n >= 100) return `$${n.toFixed(0)}`
  if (n >= 10) return `$${n.toFixed(2)}`
  return `$${n.toFixed(3)}`
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

export function spark(values: readonly number[], width: number): string {
  if (values.length === 0 || width <= 0) return ''
  const max = Math.max(...values)
  const n = Math.min(width, values.length)
  if (max <= 0) return '▁'.repeat(n)
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const v = values[Math.floor((i * (values.length - 1)) / Math.max(1, n - 1))] ?? 0
    out.push(BARS.charAt(Math.min(7, Math.floor((v / max) * 7.999))))
  }
  return out.join('')
}

export function bar(pct: number, width: number): string {
  const w = Math.max(1, width)
  const full = Math.round((Math.max(0, Math.min(100, pct)) / 100) * w)
  return '█'.repeat(full) + '░'.repeat(w - full)
}

export function cut(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, Math.max(1, max - 1))}…` : one
}

export function pad(text: string, width: number, right = false): string {
  const t = text.length > width ? text.slice(0, width) : text
  return right ? t.padStart(width) : t.padEnd(width)
}

export function today(now: number): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function startOfDay(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
