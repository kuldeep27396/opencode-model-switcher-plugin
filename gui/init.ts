// Model switcher: the composer toolbar's chart button, `mod+shift+m` and `/switch-model` open one
// dialog with two tabs. Models lists every provider's models with a provider sidebar, search and
// sorting by recency, name, recorded tokens or cost. Usage compares recorded cost and tokens per
// provider, model or agent over 7, 30 or 90 days from `/api/experimental/session/stats`, with this
// session's context and any plan limits. Agent totals are read on demand (`./usage`).

import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { agentUsage, DAY, modelKey, summarize, type AgentReport, type Breakdown } from "./usage"

const ALL = "all"
const MAX_RECENT = 8

type Model = {
  providerId: string
  modelId: string
  name: string
  providerName?: string
  free?: boolean
  paid?: boolean
}

type Recent = {
  providerId: string
  modelId: string
}

function fmtTokens(n: number) {
  if (!Number.isFinite(n)) return "0"
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B"
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M"
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K"
  return String(Math.round(n))
}

function fmtCost(n: number) {
  if (!Number.isFinite(n) || n <= 0) return "$0.00"
  if (n < 0.01) return "$" + n.toFixed(4)
  return "$" + n.toFixed(2)
}

function percent(value: number) {
  return `${Number(value.toFixed(1))}%`
}

export default plugin.defineWindow((ctx) => {
    const Composer = ctx.GetService("Composer")
    const Models = ctx.GetService("Models")
    const Sessions = ctx.GetService("Sessions")
    const Dialog = ctx.GetService("Dialog")
    const Store = ctx.GetService("Store")
    const Server = ctx.GetService("Server")
    const Servers = ctx.GetService("Servers")
    const System = ctx.GetService("System")
    const I18n = ctx.GetService("I18n")

    const search = ctx.CreateEditor("")
    const provider = Store.Memory("provider", ALL)
    const tab = Store.Memory("tab", "models")
    const recent = Store.Value<Recent[]>("recent", [])
    const modelSort = Store.Memory("model-sort", "recent")
    const group = Store.Memory("group", "providers")
    const measure = Store.Memory("measure", "cost")
    const order = Store.Memory("order", "desc")
    const period = Store.Memory("days", "30")
    const snapshot = Store.Memory("snapshot", 0)
    const details = Store.Memory("details", false)
    const allowances = Store.Memory("allowances", false)
    const agents = Store.Memory<AgentReport>("agents", { rows: [], status: "" })
    let scan = 0

    function keyOf(model: Recent) {
        return modelKey(model.providerId, model.modelId)
    }

    function providerLabel(model: Model) {
        return model.providerName || model.providerId
    }

    function startTime() {
        return (Math.floor(snapshot.Get() / DAY) + 1 - Number(period.Get())) * DAY
    }

    async function loadAgents() {
        const id = ++scan
        const target = Servers.Current()
        agents.Set({ rows: [], status: target ? I18n.T("agents.reading") : I18n.T("agents.unavailable") })
        if (!target) return
        await agentUsage(Server, target, startTime(), snapshot.Get(),
            () => id === scan && target === Servers.Current() && Dialog.IsOpen("picker"),
            report => agents.Set(report),
            (key, args) => I18n.T(key, args))
    }

    function open(which: "models" | "usage", query?: string) {
        scan++
        search.SetText(query?.trim() ?? "")
        provider.Set(ALL)
        snapshot.Set(System.Now())
        group.Set("providers")
        tab.Set(which)
        Dialog.Open("picker")
    }

    function pick(model: Model) {
        if (!Composer.Active()) return
        Composer.SetModel(model.providerId, model.modelId)
        const next = [
            { providerId: model.providerId, modelId: model.modelId },
            ...recent.Get().filter(item => keyOf(item) !== keyOf(model)),
        ].slice(0, MAX_RECENT)
        recent.Set(next)
        Dialog.Close()
        Composer.Focus()
    }

    function catalog(): Model[] {
        return Models.List() ?? []
    }

    function providers(models: Model[]) {
        const seen = new Map<string, string>()
        for (const model of models) seen.set(model.providerId, providerLabel(model))
        return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]))
    }

    function visible(models: Model[], usage?: Map<string, Breakdown>) {
        const query = search.Text().trim().toLowerCase()
        const selected = provider.Get()
        const matches = models.filter(model => {
            if (selected !== ALL && model.providerId !== selected) return false
            if (!query) return true
            const hay = `${model.name} ${providerLabel(model)} ${model.modelId} ${model.providerId}`.toLowerCase()
            return hay.includes(query)
        })
        const sort = modelSort.Get()
        const pinned = recent.Get().map(keyOf)
        function rank(model: Model) {
            const key = keyOf(model)
            if (sort === "recent") {
                const index = pinned.indexOf(key)
                return index < 0 ? 0 : pinned.length - index
            }
            if (sort === "name") return 0
            const entry = usage?.get(key)
            return sort === "cost" ? entry?.cost ?? -1 : entry?.tokens ?? -1
        }
        matches.sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name) || providerLabel(a).localeCompare(providerLabel(b)))
        return matches
    }

    ctx.AddCommand({
        id: "open",
        title: I18n.T("command.switch"),
        description: I18n.T("command.switch.description"),
        keywords: "model provider picker",
        section: "model",
        group: I18n.T("category.model"),
        bind: "mod+shift+m",
        editable: true,
        featured: true,
        slash: { name: "switch-model", arguments: true },
        run: input => open("models", input),
    })

    ctx.AddCommand({
        id: "usage",
        title: I18n.T("command.usage"),
        description: I18n.T("command.usage.description"),
        keywords: "usage tokens cost context",
        section: "model",
        group: I18n.T("category.model"),
        featured: true,
        slash: { name: "model-usage" },
        run: () => open("usage"),
    })

    ctx.AddSlot({
        id: "switch",
        at: "composer.toolbar",
        render: view => ui.iconButton({
            icon: "window-analytics",
            label: I18n.T("toolbar.open"),
            help: I18n.T("toolbar.open.description"),
            helpSide: "top",
            onPress: view.Handler(() => open("models")),
        }),
    })

    ctx.AddDialog({
        id: "picker",
        title: I18n.T("dialog.title"),
        size: "large",
        onDismiss: () => { scan++ },
        render: view => {
            const models = catalog()
            const current = Composer.Model()
            const session = Sessions.Routed()
            const selected = provider.Get()
            const activeTab = tab.Get()
            const days = Number(period.Get())
            const from = startTime()
            const until = snapshot.Get()
            const stats = Server.Resource(`/api/experimental/session/stats?from=${from}&to=${until}&tools=none&timezone=UTC`, until)
            const limits = activeTab === "usage" ? Server.Resource(
                "/api/experimental/usage/limits?location%5Bdirectory%5D=" + Server.EncodeUri(Composer.Directory()), until,
            ) : null
            const usage = session?.usage
            const input = usage?.input ?? 0
            const output = usage?.output ?? 0
            const reasoning = usage?.reasoning ?? 0
            const cacheRead = usage?.cacheRead ?? 0
            const cacheWrite = usage?.cacheWrite ?? 0
            const used = input + output + reasoning + cacheRead + cacheWrite
            const providerId = session?.usageProviderId || session?.providerId || current?.providerId || ""
            const modelId = session?.usageModelId || session?.modelId || current?.modelId || ""
            const info = providerId && modelId ? Models.Get(providerId, modelId) : null
            const limit = info?.contextLimit ?? 0
            const cost = session?.cost ?? 0
            const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0
            const version = [
                search.Version(), provider.Version(), tab.Version(), recent.Version(),
                Servers.Current(), until, days, stats.status, stats.generation, limits?.generation, limits?.status,
                modelSort.Version(), group.Version(), measure.Version(), order.Version(), details.Version(),
                allowances.Version(), agents.Version(), models.map(keyOf).join(","),
                current ? keyOf(current) : "", selected,
                session?.id ?? "", session?.version ?? 0,
                cost, input, output, reasoning, cacheRead, cacheWrite, limit, info?.modelName ?? "",
            ].join(":")

            return view.Memo("picker", version, () => {
                const history = stats.status === "ready" ? summarize(stats.json?.data ?? stats.json, from, days) : null
                const notice = stats.status === "loading" ? I18n.T("status.loading") : history ? "" : I18n.T("status.unavailable")
                const names = new Map(providers(models))

                function hint(text: string) {
                    return ui.text(text, { size: 11, color: "text-weak", shrink: true, truncate: true, help: text })
                }

                function pair(label: string, value: string) {
                    return ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [hint(label), ui.text(value, { size: 12, weight: "medium" })])
                }

                function segment(label: string, value: string, items: string[][], change: (id: string) => void) {
                    return ui.segmented({
                        label, value, showLabels: true, items: items.map(([id, label]) => ({ id, label })),
                        onChange: view.Handler(event => {
                            if (event.value && items.some(item => item[0] === event.value)) return change(event.value)
                        }),
                    })
                }

                function modelsView() {
                    function providerItem(id: string, name: string, count: number) {
                        const active = selected === id
                        return ui.option({ key: "provider-" + id, w: "full", selected: active, radius: 6, onPress: view.Handler(() => provider.Set(id)) }, [
                            ui.row({ w: "full", align: "center", justify: "between", gap: 6, px: 8, py: 7 }, [
                                ui.text(name, { size: 12, weight: active ? "semibold" : "regular", grow: 1, shrink: true, truncate: true, help: name }),
                                ui.text(String(count), { size: 11, color: "text-weak" }),
                            ]),
                        ])
                    }

                    const matches = visible(models, history?.models)
                    const sidebar = ui.col({ w: 170, h: "full", shrink: true, gap: 3, scrollY: true, fill: "surface-1", radius: 8, pad: 6 }, [
                        ui.text(I18n.T("providers.title"), { size: 11, weight: "semibold", color: "text-weak", px: 8, py: 6, tracking: 0.3 }),
                        providerItem(ALL, I18n.T("providers.all"), models.length),
                        ...[...names].map(([id, name]) => providerItem(id, name, models.filter(model => model.providerId === id).length)),
                    ])

                    const right = ui.col({ h: "full", grow: 1, shrink: true, minW: 0, minH: 0, gap: 10 }, [
                        ui.field({
                            key: "model-search", editor: search, w: "full",
                            placeholder: selected === ALL ? I18n.T("search.all") : I18n.T("search.provider", { provider: names.get(selected) ?? "" }),
                            size: "small", focusDown: "model-list", icon: "magnifying-glass", clearable: search.Text().length > 0,
                            onSubmit: view.Handler(() => { if (matches.length) pick(matches[0]) }),
                        }),
                        ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                            hint(I18n.T("models.count", { count: matches.length })),
                            segment(I18n.T("sort.models"), modelSort.Get(), [
                                ["recent", I18n.T("sort.recent")], ["name", I18n.T("sort.name")],
                                ["tokens", I18n.T("sort.mostUsed")], ["cost", I18n.T("sort.cost")],
                            ], id => modelSort.Set(id)),
                        ]),
                        matches.length ? ui.virtualList({
                            key: "model-list", w: "full", h: "full", grow: 1, shrink: true, minH: 0,
                            count: matches.length, estimatedRowHeight: selected === ALL ? 46 : 34, version,
                            rowKey: index => keyOf(matches[index]),
                            renderRow: index => {
                                const model = matches[index]
                                const active = current && keyOf(current) === keyOf(model)
                                const amount = history?.models.get(keyOf(model))
                                const trailing = amount ? modelSort.Get() === "cost" ? fmtCost(amount.cost) : I18n.T("usage.tokens", { count: fmtTokens(amount.tokens) })
                                    : model.free ? I18n.T("model.free") : model.paid ? I18n.T("model.paid") : ""
                                return ui.option({ key: keyOf(model), w: "full", selected: !!active, radius: 6, onPress: view.Handler(() => pick(model)) }, [
                                    ui.row({ w: "full", align: "center", px: 8, py: 7, gap: 10 }, [
                                        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
                                            ui.text(model.name, { size: 13, weight: active ? "semibold" : "medium", truncate: true, help: model.name }),
                                            selected === ALL ? hint(providerLabel(model)) : null,
                                        ]),
                                        trailing ? hint(trailing) : null,
                                        active ? ui.icon("check", { size: 14, color: "accent" }) : null,
                                    ]),
                                ])
                            },
                        }) : hint(models.length ? I18n.T("models.noMatches") : I18n.T("models.noProviders")),
                        ui.row({ w: "full", justify: "between" }, [
                            hint(notice || I18n.T("models.footer", { days })), hint(I18n.T("models.keys")),
                        ]),
                    ])

                    return ui.row({ w: "full", h: "full", grow: 1, shrink: true, minH: 0, gap: 16 }, [sidebar, right])
                }

                function sessionView() {
                    if (!session) return null
                    const context = usage && limit ? "  ·  " + I18n.T("session.contextPct", { pct: percent(pct) }) : ""
                    return ui.collapsible({
                        w: "full", title: I18n.T("session.title", { cost: fmtCost(cost) }) + context,
                        open: details.Get(), size: "small", onToggle: view.Handler(event => details.Set(!!event.open)),
                    }, [
                        ui.col({ w: "full", pad: 10, gap: 6 }, [
                            hint(I18n.T("session.lastStep", { provider: info?.providerName || providerId, model: info?.modelName || modelId })),
                            usage && limit ? pair(
                                I18n.T("session.context", { used: fmtTokens(used), limit: fmtTokens(limit) }),
                                I18n.T("session.left", { left: fmtTokens(Math.max(0, limit - used)) }),
                            ) : null,
                            usage && limit ? ui.progressBar({ value: Math.min(limit, used), max: limit, height: 4,
                                tone: pct > 85 ? "danger" : pct > 65 ? "warning" : "accent" }) : null,
                            ...(usage ? [
                                pair(I18n.T("session.input"), I18n.Number(input)), pair(I18n.T("session.output"), I18n.Number(output)),
                                pair(I18n.T("session.reasoning"), I18n.Number(reasoning)), pair(I18n.T("session.cacheRead"), I18n.Number(cacheRead)),
                                pair(I18n.T("session.cacheWrite"), I18n.Number(cacheWrite)),
                            ] : [hint(I18n.T("session.noStep"))]),
                            hint(I18n.T("session.note")),
                        ]),
                    ])
                }

                function limitsView() {
                    const data = limits?.json?.data ?? limits?.json
                    const meters: { label: string; used: number; left: string; reset?: number }[] = []
                    for (const name of ["rolling", "weekly", "monthly"]) {
                        const meter = data?.go?.[name]
                        if (!Number.isFinite(meter?.percent) || meter.percent < 0 || meter.percent > 100) continue
                        meters.push({
                            label: I18n.T("limits.go." + name), used: meter.percent,
                            left: meter.limited ? I18n.T("limits.reached") : I18n.T("limits.left", { pct: percent(100 - meter.percent) }),
                            reset: meter.resetsAt,
                        })
                    }
                    if (Array.isArray(data?.budgets)) {
                        for (const b of data.budgets) {
                            if (!Number.isFinite(b?.limit) || b.limit < 0) continue
                            const entries = b.per === "model" && Array.isArray(b.models) ? b.models : [b]
                            for (const entry of entries) {
                                if (!Number.isFinite(entry?.spent)) continue
                                const name = entry.name || (b.shared ? I18n.T("limits.shared") : I18n.T("limits.monthly"))
                                meters.push({
                                    label: I18n.T("limits.console", { name, limit: fmtCost(b.limit) }),
                                    used: b.limit ? Math.min(100, entry.spent / b.limit * 100) : 100,
                                    left: I18n.T("limits.moneyLeft", { left: fmtCost(Math.max(0, b.limit - entry.spent)) }),
                                    reset: b.resetsAt,
                                })
                            }
                        }
                    }
                    if (!meters.length) {
                        return hint(limits?.status === "loading" ? I18n.T("limits.checking")
                            : limits?.status === "error" ? I18n.T("limits.unavailable") : I18n.T("limits.none"))
                    }
                    const highest = meters.reduce((a, b) => a.used >= b.used ? a : b)
                    return ui.collapsible({
                        w: "full", title: I18n.T("limits.title", { label: highest.label, left: highest.left }),
                        open: allowances.Get(), size: "small", onToggle: view.Handler(event => allowances.Set(!!event.open)),
                    }, [
                        ui.col({ w: "full", pad: 10, gap: 8 }, meters.map(m => ui.col({ w: "full", gap: 4 }, [
                            pair(m.label, I18n.T("limits.used", { pct: percent(m.used), left: m.left })),
                            ui.progressBar({ value: m.used, height: 4, tone: m.used >= 95 ? "danger" : "accent" }),
                            typeof m.reset === "number" ? hint(I18n.T("limits.resets", { date: I18n.Date(m.reset, "monthDayTime") })) : null,
                        ]))),
                    ])
                }

                function usageView() {
                    const metric = measure.Get() === "tokens" ? "tokens" : "cost"
                    const byAgent = group.Get() === "agents"
                    const agentData = agents.Get()
                    const rows = byAgent ? agentData.rows.slice() : history
                        ? [...(group.Get() === "models" ? history.models : history.providers).values()] : []
                    const total = byAgent ? rows.reduce((sum, row) => sum + row[metric], 0) : history?.total[metric] ?? 0
                    const labels = new Map(models.map(m => [keyOf(m), m.name]))
                    function name(row: Breakdown) {
                        if (!row.providerId) return row.id
                        const provider = names.get(row.providerId) || row.providerId
                        return row.modelId ? `${labels.get(row.id) || row.modelId}  ·  ${provider}` : provider
                    }
                    const sort = order.Get()
                    rows.sort((a, b) => (sort === "name" ? 0 : (a[metric] - b[metric]) * (sort === "desc" ? -1 : 1))
                        || name(a).localeCompare(name(b)))
                    const status = byAgent ? agentData.status : notice
                    const isCost = metric === "cost"
                    const format = isCost ? fmtCost : fmtTokens
                    const dates = history?.values.map((_, i) => new Date(from + i * DAY).toISOString().slice(5, 10)) ?? []
                    return ui.col({ w: "full", h: "full", grow: 1, shrink: true, minH: 0, gap: 12, scrollY: true }, [
                        ui.row({ w: "full", justify: "between", align: "center" }, [
                            segment(I18n.T("time.title"), period.Get(), [
                                ["7", I18n.T("time.7")], ["30", I18n.T("time.30")], ["90", I18n.T("time.90")],
                            ], id => {
                                period.Set(id)
                                if (byAgent) return loadAgents()
                            }),
                            segment(I18n.T("measure.title"), metric, [
                                ["cost", I18n.T("measure.cost")], ["tokens", I18n.T("measure.tokens")],
                            ], id => measure.Set(id)),
                        ]),
                        history ? ui.row({ w: "full", gap: 16, pad: 12, radius: 8, fill: "surface-1", align: "center" }, [
                            ui.col({ w: 158, gap: 4 }, [
                                hint(isCost ? I18n.T("usage.recordedCost") : I18n.T("usage.processedTokens")),
                                ui.metric({ text: format(history.total[metric]), value: history.total[metric], size: 21, weight: "semibold" }),
                                hint(isCost ? I18n.T("usage.tokens", { count: fmtTokens(history.total.tokens) })
                                    : I18n.T("usage.recorded", { cost: fmtCost(history.total.cost) })),
                            ]),
                            ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
                                ui.chart({ w: "full", kind: "bar", height: 54, labels: dates,
                                    series: [{ name: I18n.T("usage.steps"), values: history.values, color: "accent" }] }),
                                ui.row({ w: "full", justify: "between" }, [
                                    hint(dates[0]), hint(I18n.T("usage.stepsPerDay")), hint(dates[days - 1]),
                                ]),
                            ]),
                        ]) : hint(notice),
                        sessionView(),
                        limitsView(),
                        ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
                            segment(I18n.T("group.title"), group.Get(), [
                                ["providers", I18n.T("group.providers")], ["models", I18n.T("group.models")], ["agents", I18n.T("group.agents")],
                            ], id => {
                                scan++
                                group.Set(id)
                                if (id === "agents") return loadAgents()
                            }),
                            ui.select({
                                w: 142, label: I18n.T("sort.usage"), value: sort, options: [
                                    { value: "desc", label: I18n.T("sort.highest") }, { value: "asc", label: I18n.T("sort.lowest") },
                                    { value: "name", label: I18n.T("sort.nameAZ") },
                                ], onChange: view.Handler(event => { if (event.value) order.Set(event.value) }),
                            }),
                        ]),
                        byAgent && status ? hint(status) : null,
                        !rows.length && !status ? hint(I18n.T("usage.none")) : null,
                        rows.length && !total && isCost ? hint(I18n.T("usage.noCost")) : null,
                        ...rows.map(row => {
                            const share = total > 0 ? row[metric] * 100 / total : 0
                            const secondary = isCost ? I18n.T("usage.tokens", { count: fmtTokens(row.tokens) }) : fmtCost(row.cost)
                            const text = name(row)
                            return ui.col({ key: row.id, w: "full", gap: 5, py: 3 }, [
                                ui.row({ w: "full", justify: "between", align: "center", gap: 12 }, [
                                    ui.text(text, { size: 13, weight: "medium", truncate: true, shrink: true, help: text }),
                                    ui.text(format(row[metric]), { size: 13, weight: "semibold" }),
                                ]),
                                total > 0 ? ui.progressBar({ value: Math.min(100, share), height: 4, label: I18n.T("usage.share", { name: text }) }) : null,
                                hint(total > 0 ? I18n.T(isCost ? "usage.shareOfCost" : "usage.shareOfTokens", { pct: percent(share), secondary }) : secondary),
                            ])
                        }),
                        hint(byAgent ? I18n.T("usage.agentsNote") : I18n.T("usage.serverNote")),
                    ])
                }

                return ui.col({ w: "full", h: "full", gap: 14, pad: 16 }, [
                    ui.tabs({
                        w: "full",
                        items: [
                            { id: "models", label: I18n.T("tab.models"), icon: "models" },
                            { id: "usage", label: I18n.T("tab.usage"), icon: "window-analytics" },
                        ],
                        value: activeTab, variant: "underline", size: "small",
                        onChange: view.Handler(event => {
                            if (event.value !== "models" && event.value !== "usage") return
                            if (event.value === "models") {
                                scan++
                                group.Set("providers")
                            }
                            tab.Set(event.value)
                        }),
                    }),
                    activeTab === "usage" ? usageView() : modelsView(),
                ])
            })
        },
    })
})
