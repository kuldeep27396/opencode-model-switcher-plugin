import { expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"

// Desktop supplies the UI constructors and services at run time. Keep the plugin's real handlers
// and rows, and back I18n with the shipped en.json so a missing key fails the test.
const KINDS = ["text", "row", "col", "option", "field", "virtualList", "icon", "collapsible", "progressBar", "tabs",
  "segmented", "select", "chart", "metric", "iconButton"]
const uiApi = {}
for (const kind of KINDS) {
  uiApi[kind] = (props, children) => kind === "text"
    ? { kind, text: props, ...children } : { ...props, kind, children: Array.isArray(children) ? children : [] }
}
const pluginApi = { defineWindow: fn => fn }
mock.module("@opencode/plugin", () => ({ default: pluginApi, ...pluginApi }))
mock.module("@opencode/ui", () => ({ default: uiApi, ...uiApi }))
const { default: install } = await import("../gui/init.ts")
const en = JSON.parse(readFileSync(new URL("../gui/locales/en.json", import.meta.url), "utf8"))
function T(key: string, args: Record<string, any> = {}) {
  const text = (args.count === 1 && en[key + ".one"]) || en[key + ".other"] || en[key]
  if (typeof text !== "string") throw Error(`Missing i18n key: ${key}`)
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(args[name]))
}

const tokens = (input: number) => ({ input, output: 2, reasoning: 1, cache: { read: 3, write: 4 } })
const usage = (providerID: string, id: string, input: number, cost: number, variant = "") =>
  ({ model: { providerID, id, variant }, tokens: tokens(input), cost, steps: 1 })
const stats = {
  tokens: tokens(90), cost: 10, steps: 3, activity: [{ date: "2026-12-28", steps: 3 }],
  models: [usage("a", "shared", 30, 1), usage("b", "shared", 20, 7), usage("a", "shared", 20, 2, "high")],
}
const now = Date.UTC(2026, 11, 30, 12)
function setup(status = "ready") {
  const commands: Record<string, any> = {}, paths: string[] = [], picked: any[] = [], pills: any[] = [], slots: any[] = []
  let dialog: any, query = ""
  const catalog = [
    { providerId: "b", modelId: "shared", providerName: "Beta", name: "Alpha" },
    { providerId: "a", modelId: "shared", providerName: "Alpha", name: "Zulu" },
  ]
  const services: Record<string, any> = {
    Models: { List: () => catalog, Get: (p: string, id: string) => ({ modelName: id, contextLimit: p === "a" ? 100 : 500 }) },
    Composer: { Model: () => catalog[0], Active: () => true, Directory: () => "/work", Focus() {},
      SetModel: (...args: any[]) => picked.push(args) },
    Sessions: { Routed: () => ({ id: "s", version: 2, cost: 5, usageProviderId: "a", usageModelId: "shared",
      usage: { input: 25, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }) },
    Servers: { Current: () => "local" }, System: { Now: () => now },
    I18n: { T, Date: (ms: number) => new Date(ms).toISOString(), Number: String },
    Server: {
      EncodeUri: encodeURIComponent,
      Resource(path: string) {
        paths.push(path)
        return path.includes("/stats") ? { status, json: status === "ready" ? stats : undefined, generation: 1 }
          : { status: "ready", generation: 1, json: { data: { budgets: [], go: {
            rolling: { percent: 65, limited: false, resetsAt: now + 3600000 },
          } } } }
      },
      async RequestAsync(_method: string, path: string) {
        paths.push(path)
        const data = path.startsWith("/api/session?") ? [{ id: "s", time: { updated: now } }]
          : path.includes("cursor=") ? [
            { ...stats.models[1], time: { created: now - 3000 }, agent: "plan", type: "assistant" },
            { ...stats.models[0], time: { created: 1 }, agent: "old", type: "assistant" },
          ] : [{ ...stats.models[0], time: { created: now - 1000 }, agent: "build", type: "assistant" }]
        return { ok: true, json: { data, cursor: { next: path.includes("/message?") && !path.includes("cursor=") ? "older" : null } } }
      },
    },
    Dialog: { Open() {}, Close() {}, IsOpen: () => true },
  }
  function cell(_name: string, value: any) {
    let version = 0
    return { Set: (v: any) => { value = v; version++ }, Get: () => value, Version: () => version }
  }
  install({
    GetService: (name: string) => name === "Store" ? { Memory: cell, Value: cell } : services[name],
    CreateEditor: () => ({ SetText: (text: string) => query = text, Text: () => query, Version: () => 0 }),
    AddCommand: (cmd: any) => commands[cmd.id] = cmd.run, AddDialog: (d: any) => dialog = d,
    AddComposerPill: (pill: any) => pills.push(pill), AddSlot: (slot: any) => slots.push(slot),
  })
  function nodes() {
    const out: any[] = []
    function visit(node: any) {
      if (!node) return
      out.push(node)
      if (node.kind === "virtualList") for (let i = 0; i < node.count; i++) visit(node.renderRow(i))
      if (node.kind !== "collapsible" || node.open) node.children?.forEach(visit)
    }
    visit(dialog.render({ Memo: (_: string, __: string, render: () => any) => render(), Handler: (fn: any) => fn }))
    return out
  }
  return {
    commands, paths, picked, nodes, services, pills, slots,
    text: () => nodes().map(n => n.text || n.title || n.badge).filter(Boolean).join(" "),
    choose(label: string) {
      for (const n of nodes()) {
        const item = (n.items || n.options)?.find((i: any) => i.label === label)
        if (item) return n.onChange({ value: item.id ?? item.value })
      }
      throw Error(`Missing control: ${label}`)
    },
  }
}

test("one toolbar button opens the provider list, with no second model pill", () => {
  const app = setup()
  expect(app.pills).toHaveLength(0)
  const toolbar = app.slots.filter(slot => slot.at === "composer.toolbar")
  expect(toolbar).toHaveLength(1)
  const button = toolbar[0].render({ Handler: fn => fn }, { compact: true })
  expect(button.label).toBeTruthy()
  button.onPress()
  expect(app.nodes().find(n => n.kind === "tabs").value).toBe("models")
  app.nodes().find(n => n.key === "provider-a").onPress()
  expect(app.nodes().find(n => n.key === "model-list").count).toBe(1)
  app.choose("Usage")
  expect(app.nodes().some(n => n.kind === "chart")).toBe(true)
})

test("sort across providers, merge variants, and pick the first visible result", () => {
  const app = setup()
  app.commands.open()
  app.choose("Most used")
  expect(app.text()).toContain("70 tokens")
  app.nodes().find(n => n.kind === "field").onSubmit()
  expect(app.picked).toEqual([["a", "shared"]])
  app.commands.open()
  app.choose("Cost")
  app.nodes().find(n => n.kind === "field").onSubmit()
  expect(app.picked[1]).toEqual(["b", "shared"])
  app.commands.open("Zulu")
  app.nodes().find(n => n.kind === "field").onSubmit()
  expect(app.picked[2]).toEqual(["a", "shared"])
})

test("history uses server totals, a zero-filled date range and separate allowance figures", () => {
  const app = setup()
  app.commands.usage()
  app.choose("7 days")
  app.choose("Tokens")
  expect(app.nodes().find(n => n.kind === "chart").series[0].values).toEqual([0, 0, 0, 0, 3, 0, 0])
  expect(app.text()).toContain("70%")
  expect(app.text()).toContain("35% left")
  expect(app.text()).toContain("25%")
  app.choose("Cost")
  expect(app.text()).toContain("$7.00")
  expect(app.text()).toContain("$3.00")
  expect(app.paths.some(p => p.includes("from=1798070400000"))).toBe(true)
})

test("agent history is lazy, paginated and excludes older messages", async () => {
  const app = setup()
  app.commands.usage()
  app.nodes()
  expect(app.paths.some(p => p.startsWith("/api/session?"))).toBe(false)
  await app.choose("Agents")
  expect(app.text()).toContain("build")
  expect(app.text()).toContain("plan")
  expect(app.text()).not.toContain("old")
  expect(app.text()).toContain("$7.00")
})

test("history errors preserve search, model switching and session info", () => {
  const app = setup("error")
  app.commands.open("Alpha")
  app.nodes().find(n => n.kind === "field").onSubmit()
  expect(app.picked.length).toBe(1)
  app.commands.usage()
  expect(app.text()).toContain("unavailable")
  expect(app.text()).toContain("$5.00")
})

test("every string goes through en.json, with no unused keys", () => {
  const source = ["init.ts", "usage.ts"]
    .map(name => readFileSync(new URL("../gui/" + name, import.meta.url), "utf8"))
    .join("\n")
  const used = new Set([...source.matchAll(/"([a-z]+(?:\.[A-Za-z0-9]+)+)"/g)].map(m => m[1]))
  used.delete("composer.toolbar")
  for (const name of ["rolling", "weekly", "monthly"]) used.add("limits.go." + name)
  const defined = new Set(Object.keys(en).map(key => key.replace(/\.(one|other)$/, "")))
  expect([...used].filter(key => !defined.has(key))).toEqual([])
  expect([...defined].filter(key => !used.has(key))).toEqual([])
})
