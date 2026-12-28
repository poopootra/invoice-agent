/** 公開した定義どおりの引数だけを受け付け、画面と同じ台帳を扱うことを確かめる。 */
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test, type TestContext } from "node:test"

import { InvoiceTools } from "@invoice/core/agent"
import { STATUS_LABELS } from "@invoice/core/list"
import { Store } from "@invoice/core/store"
import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv"

import {
  AgentDesk,
  CLIENT,
  DATE,
  OTHER,
  assertPrivate,
  ledgerState,
} from "../../../packages/core/test/agent-fixture.ts"
import { buildServer } from "../src/server.ts"
import { TOOLS, type ToolName } from "../src/tools.ts"

type Given = Record<string, unknown>

const TARGET = { client_id: 1, transfer_date: DATE }
const EXPORT = { ...TARGET, preview_id: "x", confirmed: true }

async function connect(t: TestContext, tools: InvoiceTools) {
  const [near, far] = InMemoryTransport.createLinkedPair()
  await buildServer(tools).connect(far)
  const client = new Client({ name: "test", version: "1" })
  await client.connect(near)
  t.after(() => client.close())

  async function reply(name: string, given: Given) {
    const { content, structuredContent, isError } = await client.callTool({
      name,
      arguments: given,
    })
    const [only, ...others] = content
    assert.ok(only?.type === "text" && !others.length)
    return { text: only.text, structuredContent, isError }
  }
  return {
    client,
    /** 成功した結果。文と構造化データは同じ内容で、口座と依頼人の情報を含まない。 */
    async ask(name: ToolName, given: Given = {}) {
      const { text, structuredContent, isError } = await reply(name, given)
      assert.equal(isError, false, text)
      assert.deepEqual(JSON.parse(text), structuredContent)
      assertPrivate(structuredContent)
      return JSON.parse(text)
    },
    async refused(name: ToolName, given: Given = {}) {
      const { text, structuredContent, isError } = await reply(name, given)
      assert.deepEqual([isError, structuredContent], [true, undefined], text)
      return text
    },
  }
}

test("一覧から再取得までの依頼を、画面と共通の台帳で行う", async (t) => {
  const desk = new AgentDesk(t)
  const [first, second] = [desk.approved("A-1"), desk.approved("A-2")]
  desk.add("A-3")
  desk.approved("B-1", { recipient: OTHER })
  const { ask, refused } = await connect(t, desk.tools)

  const listed = await ask("list_clients")
  assert.deepEqual(
    listed.clients.map(({ name }: { name: string }) => name),
    [CLIENT, OTHER]
  )
  const numbers = async (given: Given) =>
    (await ask("list_invoice", given)).invoices.map((row: Given) => row.invoice_number)
  const company = { client_id: desk.client.id }
  assert.deepEqual(await numbers({ ...company, status: "approved" }), ["A-2", "A-1"])
  // 省略できる引数は、null を渡しても省略と同じ。
  assert.deepEqual(await numbers({ client_id: null, status: null, query: "B-1" }), ["B-1"])

  const before = ledgerState(desk.store)
  const target = { ...company, transfer_date: DATE }
  const preview = await ask("preview_zengin", target)
  assert.deepEqual(preview.invoice_ids, [first.id, second.id])
  const request = { ...target, preview_id: preview.preview_id }
  assert.match(
    await refused("export_zengin", { ...request, confirmed: false }),
    /プレビューの内容を確かめて/
  )
  assert.deepEqual(ledgerState(desk.store), before)

  const created = await ask("export_zengin", { ...request, confirmed: true })
  const [name, content] = desk.store.download(created.batch_id)
  const target_path = path.join(desk.exports, name)
  assert.deepEqual([created.path, created.saved], [target_path, true])
  assert.deepEqual(fs.readFileSync(target_path), content)
  const { exports } = await ask("list_exports", company)
  assert.deepEqual(
    exports.map((entry: Given) => entry.batch_id),
    [created.batch_id]
  )
  const saved = await ask("download_zengin", { batch_id: created.batch_id })
  assert.deepEqual([saved.path, saved.created], [target_path, false])
  assert.equal(desk.store.history().length, 1)
})

test("引数は、型を変換せず、余分なものを無視しない", async (t) => {
  const desk = new AgentDesk(t)
  const { refused } = await connect(t, desk.tools)
  const names = ["summaries", "clients", "history", "batch", "download"] as const
  const used = names.map((name) => t.mock.method(Store.prototype, name))
  const values: [ToolName, Given, string, unknown[]][] = [
    ["list_invoice", {}, "client_id", ["1", true, 1.5, 0]],
    ["list_invoice", {}, "status", [["draft"], false]],
    ["list_invoice", {}, "unassigned", ["true", 1, null]],
    ["list_exports", {}, "client_id", [[1]]],
    ["preview_zengin", TARGET, "client_id", ["1", null]],
    ["preview_zengin", TARGET, "transfer_date", [20270129, null]],
    ["preview_zengin", TARGET, "invoice_ids", [[], 1, "[1]", ["1"], [1, true]]],
    ["export_zengin", EXPORT, "confirmed", ["true", 1]],
    ["export_zengin", EXPORT, "allow_reexport", ["false", 0, null]],
    ["download_zengin", {}, "batch_id", ["1", 1.5, null]],
  ]
  for (const [name, given, key, wrong] of values) {
    for (const value of wrong) {
      const message = await refused(name, { ...given, [key]: value })
      assert.ok(message.startsWith(`${key} の値を確認してください。`), message)
    }
  }
  const { confirmed: _, ...unconfirmed } = EXPORT
  const cases: [ToolName, Given, string][] = [
    ["list_clients", { demo: false }, "demo は指定できません。"],
    ["list_invoice", { client: CLIENT }, "client は指定できません。"],
    ["preview_zengin", { client_id: 1 }, "transfer_date を指定してください。"],
    ["export_zengin", unconfirmed, "confirmed を指定してください。"],
    ["export_zengin", { ...EXPORT, output_dir: "/tmp" }, "output_dir は指定できません。"],
    ["download_zengin", { batch_id: 1, db: "x" }, "db は指定できません。"],
    [
      "download_zengin",
      { constructor: 1 },
      "constructor は指定できません。 batch_id を指定してください。",
    ],
  ]
  for (const [name, given, message] of cases) assert.equal(await refused(name, given), message)
  for (const { mock } of used) assert.equal(mock.callCount(), 0)
})

test("失敗の理由は伝え、パス、SQL、例外の文は、応答にもログにも出さない", async (t) => {
  const desk = new AgentDesk(t)
  desk.add("A-1")
  const { client, ask, refused } = await connect(t, desk.tools)
  const logged = t.mock.method(console, "error", () => {})
  assert.match(await refused("list_exports", { client_id: 99 }), /#99/)
  assert.ok(
    (await refused("list_invoice", { status: "確認済み" })).includes(
      Object.keys(STATUS_LABELS).join(" / ")
    )
  )
  const stale = { ...EXPORT, client_id: desk.client.id }
  assert.match(await refused("export_zengin", stale), /未出力の確認済みの請求書がありません/)

  const failing = async (error: unknown) => {
    const { mock } = t.mock.method(Store.prototype, "summaries", () => {
      throw error
    })
    const message = await refused("list_invoice")
    mock.restore()
    return message
  }
  const locked = Object.assign(new Error("内部"), { code: "SQLITE_BUSY" })
  const denied = Object.assign(new Error("内部"), { errno: -13, syscall: "open", path: "/内部" })
  for (const error of [locked, denied, new Error("SELECT 内部", { cause: locked })]) {
    assert.equal(
      await failing(error),
      "データにアクセスできません。保存先と空き容量を確認してください。"
    )
  }
  assert.equal(logged.mock.callCount(), 0)

  // 想定外の例外は、手元の標準エラーに、操作と種類だけを残す。
  const unexpected = Object.assign(new TypeError("内部"), { params: ["内部"] })
  const message = await failing(new Error("UPDATE 内部", { cause: unexpected }))
  assert.equal(message, "処理中に問題が発生しました。サーバーのログを確認してください。")
  assert.deepEqual(
    logged.mock.calls.map((call) => call.arguments),
    [["list_invoice を処理できませんでした。Error < TypeError"]]
  )

  // UTF-8で表せない保存先でも、応答全体が読めなくなることはない。
  t.mock.method(InvoiceTools.prototype, "downloadZengin", () => ({ path: "/exports-\udcff/1.dat" }))
  assert.deepEqual(await ask("download_zengin", { batch_id: 1 }), { path: "/exports-\ufffd/1.dat" })
  for (const name of ["approve_invoice", "toString"]) {
    await assert.rejects(client.callTool({ name, arguments: {} }), (error) => {
      assert.ok(error instanceof Error && "code" in error)
      assert.equal(error.code, -32602)
      return true
    })
  }
  assert.equal((await ask("list_invoice")).count, 1)
})

test("記録した後に保存できなくても、失敗とは伝えず、再取得を案内する", async (t) => {
  const desk = new AgentDesk(t)
  desk.approved("A-1")
  const { ask } = await connect(t, desk.tools)
  const target = { client_id: desk.client.id, transfer_date: DATE }
  const { preview_id } = await ask("preview_zengin", target)
  const { mock } = t.mock.method(Store.prototype, "download", () => {
    throw Object.assign(new Error("内部"), { errno: -28, syscall: "write" })
  })
  const created = await ask("export_zengin", { ...target, preview_id, confirmed: true })
  mock.restore()
  assert.deepEqual([created.path, created.saved], [null, false])
  assert.match(created.message, /もう一度作成せず/)

  const saved = await ask("download_zengin", { batch_id: created.batch_id })
  assert.equal(saved.created, true)
  assert.deepEqual(fs.readFileSync(saved.path), desk.store.download(created.batch_id)[1])
  assert.equal(desk.store.history().length, 1)
})

test("接続中の台帳と、操作ごとの影響を知らせる", async (t) => {
  const desk = new AgentDesk(t)
  const normal = new Store(path.join(desk.folder, "normal.sqlite3"))
  for (const [store, label] of [
    [desk.store, "検証用"],
    [normal, "通常の業務用"],
  ] as const) {
    const { client, ask } = await connect(t, new InvoiceTools(store, { newline: "none" }))
    assert.ok(client.getInstructions()?.startsWith(`接続中の台帳は${label}。`))
    assert.equal((await ask("list_clients")).demo, store.demo)

    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map(({ name }) => name),
      Object.keys(TOOLS)
    )
    const hinted = (hint: "readOnlyHint" | "destructiveHint" | "idempotentHint") =>
      tools.filter(({ annotations }) => annotations?.[hint]).map(({ name }) => name)
    const reading = ["list_clients", "list_invoice", "preview_zengin", "list_exports"]
    assert.deepEqual(hinted("readOnlyHint"), reading)
    assert.deepEqual(hinted("destructiveHint"), ["export_zengin"])
    assert.deepEqual(hinted("idempotentHint"), ["download_zengin"])
  }
})

test("定義は、引数を検査または変換する接続先でも使える", () => {
  const needed: Partial<Record<ToolName, Given>> = {
    preview_zengin: TARGET,
    export_zengin: EXPORT,
    download_zengin: { batch_id: 1 },
  }
  const accepts = (schema: object, value: unknown) =>
    new AjvJsonSchemaValidator().getValidator(schema)(value).valid
  for (const [name, { inputSchema }] of Object.entries(TOOLS)) {
    const given = needed[name as ToolName] ?? {}
    assert.deepEqual(inputSchema.required.toSorted(), Object.keys(given).toSorted(), name)
    assert.ok(accepts(inputSchema, given), name)
    assert.ok(!accepts(inputSchema, { ...given, db: "x" }), name)
    // additionalProperties に真偽値があると、Google のSDKはツールを変換できない。
    assert.ok(!("additionalProperties" in inputSchema))
    for (const [key, spec] of Object.entries(inputSchema.properties)) {
      assert.ok(spec.description, `${name}.${key}`)
      if ("default" in spec) assert.ok(accepts(spec, spec.default), `${name}.${key}`)
    }
  }
})
