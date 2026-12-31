// Model switcher's Usage tab, data only: totals, per-provider and per-model sums and the per-day
// step series from `GET /api/experimental/session/stats`, plus the on-demand agent scan. Numeric
// totals only; message text is never kept.

export const DAY = 86_400_000

export type Totals = { cost: number; tokens: number }
export type Breakdown = Totals & { id: string; providerId?: string; modelId?: string }
type Usage = {
  cost: number
  tokens: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
}
type Stats = Usage & {
  models: (Usage & { model: { providerID: string; id: string } })[]
  activity: { date: string; steps: number }[]
}
type Text = (key: string, args?: Record<string, any>) => string

export function modelKey(provider: string, model: string) {
  return provider + "\0" + model
}

function totals(row: Usage): Totals | null {
  const t = row?.tokens
  if (!t?.cache || !Number.isFinite(row.cost)) return null
  const tokens = t.input + t.output + t.reasoning + t.cache.read + t.cache.write
  return Number.isFinite(tokens) ? { cost: row.cost, tokens } : null
}

function add(rows: Map<string, Breakdown>, id: string, amount: Totals, providerId?: string, modelId?: string) {
  const entry = rows.get(id) ?? { id, providerId, modelId, cost: 0, tokens: 0 }
  entry.cost += amount.cost
  entry.tokens += amount.tokens
  rows.set(id, entry)
}

// `stats.models[]` has one row per provider, model and variant; merge variants. `from` is a UTC
// midnight, so the day buckets line up with the server's `timezone=UTC` answer.
export function summarize(stats: Stats, from: number, days: number) {
  const total = totals(stats)
  if (!total || !Array.isArray(stats.models) || !Array.isArray(stats.activity)) return null
  const providers = new Map<string, Breakdown>()
  const models = new Map<string, Breakdown>()
  for (const row of stats.models) {
    const amount = totals(row)
    const p = row?.model?.providerID
    const m = row?.model?.id
    if (!amount || !p || !m) continue
    add(providers, p, amount, p)
    add(models, modelKey(p, m), amount, p, m)
  }
  const values = Array<number>(days).fill(0)
  for (const day of stats.activity) {
    const index = (Date.parse(day?.date + "T00:00:00Z") - from) / DAY
    if (Number.isInteger(index) && index >= 0 && index < days && Number.isFinite(day.steps)) values[index] = day.steps
  }
  return { total, providers, models, values }
}

export type AgentReport = { rows: Breakdown[]; status: string }

// The aggregate endpoint has no agent dimension. Only read assistant pages on demand, keeping
// numeric totals, never message text. Use the same fork cutoff as session/stats.
export async function agentUsage(
  server: ServerService, target: string, from: number, to: number,
  active: () => boolean, update: (report: AgentReport) => void, t: Text,
) {
  const rows = new Map<string, Breakdown>()
  const unknown = t("agents.unknown")
  const report = (status: string) => {
    if (active()) update({ rows: [...rows.values()].map(row => ({ ...row })), status })
  }
  async function pages(path: string, visit: (row: any) => boolean) {
    let cursor = ""
    while (active()) {
      const query = cursor ? "cursor=" + server.EncodeUri(cursor) : "order=desc"
      const res = await server.RequestAsync("GET", path + "&" + query, undefined, { server: target, timeout: 15 })
      if (!active()) return
      const data = res.json?.data
      if (!res.ok || !Array.isArray(data)) throw Error("history")
      for (const row of data) if (!visit(row)) return
      const next = res.json.cursor?.next
      if (!next || !data.length) return
      if (typeof next !== "string" || next === cursor) throw Error("cursor")
      cursor = next
    }
  }
  try {
    const sessions = new Map<string, number>()
    await pages("/api/session?limit=50", session => {
      if (session?.id && session.time?.updated >= from) {
        sessions.set(session.id, session.fork ? Math.max(from, session.time.created) : from)
      }
      return true
    })
    let done = 0
    let failed = 0
    for (const [id, start] of sessions) {
      if (!active()) return
      try {
        await pages(`/api/session/${server.EncodeUri(id)}/message?type=assistant&limit=20`, message => {
          if (message?.type !== "assistant" || !Number.isFinite(message.time?.created)) return true
          if (message.time.created < start) return false
          if (message.time.created >= to) return true
          const amount = totals(message)
          if (amount) add(rows, message.agent || unknown, amount)
          return true
        })
      } catch {
        failed++
      }
      done++
      if (done === 1 || done % 5 === 0) report(t("agents.progress", { done, total: sessions.size }))
    }
    report(failed ? t("agents.partial", { count: failed }) : "")
  } catch {
    report(t("agents.unavailable"))
  }
}
