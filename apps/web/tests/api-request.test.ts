/** どの要求を受け付け、失敗をどう伝えるか。 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { Listing } from "@invoice/schemas"
import { expect, onTestFinished, test, vi } from "vitest"

import { createApi } from "@/server/api"
import { isLocal } from "@/server/local"

import { extract, ORIGIN, startApi, temporaryFolder, toRequest } from "./api"

const EMPTY = { invoices: [], clients: [], provider: "ChatGPT / Codex", demo: true }

test("この画面とコマンド以外からの要求を拒む", async () => {
  const { answer, refusal } = startApi()
  for (const headers of [
    { Host: "example.invalid:8765" },
    { Host: "127.0.0.1:8766" },
    { Host: "127.0.0.1" },
    { Host: undefined },
    { Origin: "https://example.invalid" },
    { Origin: "http://localhost:8765" },
    { Origin: "null" },
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
  ]) {
    const reason = await refusal(403, "GET", "/api/invoices", undefined, headers)
    expect(reason, JSON.stringify(headers)).toContain("ローカル")
  }
  // ほかのサイトのフォームからも送れる形の要求では、何も変更しない。
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
    const headers = { "X-Invoice-Request": undefined }
    expect(await refusal(403, method, "/api/batches", {}, headers), method).toContain("ローカル")
  }

  const host = "localhost:8765"
  const trusted = { Host: host, Origin: `http://${host}`, "Sec-Fetch-Site": "same-origin" }
  expect(await answer(200, "GET", "/api/invoices", undefined, trusted)).toEqual(EMPTY)
  const typed = { "Sec-Fetch-Site": "none" }
  expect(await answer(200, "GET", "/api/invoices", undefined, typed)).toEqual(EMPTY)
})

test("画面そのものは、ほかのサイトに置いたリンクからも開ける", () => {
  const visit = (path: string, headers = {}) =>
    isLocal(toRequest("GET", path, undefined, { "Sec-Fetch-Site": "cross-site", ...headers }))
  expect(visit("/")).toBe(true)
  expect(visit("/invoices/12")).toBe(true)
  for (const path of ["/?a=1", "/invoices/", "/invoices/1/", "/_next/static/a.js", "/api/source"]) {
    expect(visit(path), path).toBe(false)
  }
  expect(visit("/", { Host: "example.invalid:8765" })).toBe(false)
})

test("対応しない操作と経路は、台帳に触れずに断る", async () => {
  const { refusal, send, store } = startApi()
  for (const method of ["DELETE", "PATCH", "OPTIONS"]) {
    expect(await refusal(501, method, "/api/invoices/1"), method).toContain("対応していません")
  }
  expect((await send("HEAD", "/api/invoices")).status).toBe(501)
  for (const path of [
    "/api",
    "/api/",
    "/api/invoices/",
    "/api/invoices/abc",
    "/api/invoices/{id}",
    "/api/batches/none",
    "/api/constructor",
    "/api/invoices/1/pages/1/2",
  ]) {
    expect(await refusal(404, "GET", path), path).toContain("見つかりません")
  }
  expect(await refusal(404, "PUT", "/api/invoices", {})).toContain("見つかりません")
  expect(await refusal(404, "POST", "/api/invoices/1", {})).toContain("見つかりません")
  // 本文の不備は、経路の有無より先に知らせる。
  expect(await refusal(400, "POST", "/api/none", "{")).toContain("読み込めません")
  expect(store.clients()).toEqual([])
})

test("形式の誤った入力に、理由をJSONで返す", async () => {
  const { answer, get, refusal, setSource, source } = startApi()
  const path = "/api/batches"
  for (const [body, headers, message] of [
    ["{}", { "Content-Type": "text/plain" }, "リクエスト形式"],
    ["{}", { "Content-Type": undefined }, "リクエスト形式"],
    ["", {}, "入力サイズ"],
    ["{}", { "Content-Length": undefined }, "入力サイズ"],
    ["{}", { "Content-Length": "2.0" }, "入力サイズ"],
    ["{}", { "Content-Length": String(256 * 1024 + 1) }, "上限は256 KiB"],
    ["{}", { "Content-Length": "3" }, "中断されました"],
    ["{", {}, "読み込めません"],
    [Buffer.from('{"memo":"\xff"}', "latin1"), {}, "読み込めません"],
    ["[]", {}, "JSONオブジェクト"],
    ["null", {}, "JSONオブジェクト"],
  ] as const) {
    expect(await refusal(400, "POST", path, body, headers)).toContain(message)
  }
  // 文字コードを添えた指定も受け付ける。
  const typed = { "Content-Type": "Application/JSON; charset=utf-8" }
  expect(await refusal(400, "POST", path, "{}", typed)).toContain("出力する内容")
  expect(await refusal(400, "POST", "/api/invoices/1/review", {})).toContain("入力を確認")
  const csv = { "Content-Type": "text/csv", "Content-Length": String(4 * 1024 * 1024 + 1) }
  const preview = "/api/customers/preview?client_id=1"
  expect(await refusal(400, "POST", preview, "a", csv)).toContain("上限は4,096 KiB")

  const imported = (body: object) => refusal(400, "POST", "/api/import", body)
  expect(await imported({ mode: "manual" })).toContain("原本フォルダを設定")
  const { folder } = await setSource(source)
  expect(await imported({ folder })).toContain("明示")
  expect(await imported({ folder, mode: "manual" })).toContain("原本を照合")
  expect(await refusal(404, "GET", "/api/invoices/123")).toContain("見つかりません")
  expect(await get<Listing>("/api/invoices")).toEqual(EMPTY)
  // 深すぎる入れ子でも、処理を止めずに断る。
  const nested = `{"folder":${"[".repeat(100_000)}${"]".repeat(100_000)}}`
  await answer(400, "POST", "/api/source", nested)
})

test("以前の形式のPDFの送信は受け付けない", async () => {
  const { refusal, setSource, source, store } = startApi()
  await setSource(source)
  const reason = await refusal(
    400,
    "POST",
    "/api/import?mode=manual&name=demo.pdf",
    Buffer.from("%PDF-1.4"),
    { "Content-Type": "application/pdf" }
  )
  expect(reason).toContain("リクエスト形式")
  expect(extract).not.toHaveBeenCalled()
  expect(store.summaries()).toEqual([])
})

test("正確に扱えない大きさの番号を、別の番号に丸めずに断る", async () => {
  const { addClient, importPdf, refusal } = startApi()
  await importPdf("請求書.pdf")
  for (const id of [2n ** 53n, 2n ** 63n, 10n ** 400n]) {
    for (const path of [
      `/api/invoices/${id}`,
      `/api/invoices/${id}/pages/1`,
      `/api/invoices/1/pages/${id}`,
      `/api/batches/${id}/file`,
      `/api/customers?client_id=${id}`,
    ]) {
      expect(await refusal(400, "GET", path), path).toContain("数値")
    }
  }

  const client = await addClient()
  // JSONの数値として届く番号は、読み込んだ時点で丸められている。
  for (const id of [2 ** 63, 2 ** 53, 1.5, "1", true, null]) {
    const body = {
      items: [{ id, revision: 1 }],
      client_id: client.id,
      client_revision: client.revision,
      sender: client.sender,
      transfer_date: "2026-12-31",
    }
    await refusal(400, "POST", "/api/batches/preview", body)
    await refusal(400, "POST", "/api/batches/preview", { ...body, client_id: id })
  }
})

test("すべての応答を、ブラウザに保存させず、ほかのサイトに埋め込ませない", async () => {
  const { importPdf, send } = startApi()
  const id = await importPdf("請求書.pdf")
  for (const [path, status, type] of [
    ["/api/invoices", 200, "application/json; charset=utf-8"],
    [`/api/invoices/${id}/pages/1`, 200, "image/png"],
    ["/api/customers/template", 200, "text/csv; charset=utf-8"],
    ["/api/none", 404, "application/json; charset=utf-8"],
  ] as const) {
    const response = await send("GET", path)
    expect(response.status, path).toBe(status)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cross-origin-resource-policy": "same-origin",
      "content-security-policy": expect.stringMatching(
        /^default-src 'self';.*frame-ancestors 'none'/
      ),
    })
  }
  const template = await send("GET", "/api/customers/template")
  expect(template.headers.get("Content-Disposition")).toBe('attachment; filename="customers.csv"')
  expect(Buffer.from(await template.arrayBuffer()).toString()).toBe(
    "\ufeff顧客ID,顧客名,銀行コード,支店コード,口座種別,口座番号,口座名義カナ\r\n"
  )
})

test("台帳の障害を、口座やパスを画面にも端末にも出さずに伝える", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const reply = async (error: unknown) => {
    const respond = createApi(() => {
      throw error
    })
    const response = await respond(toRequest("GET", "/api/invoices"))
    return { status: response.status, body: await response.text() }
  }
  const unavailable = {
    status: 500,
    body: JSON.stringify({
      error: "データにアクセスできません。保存先と空き容量を確認してください。",
    }),
  }
  const failed = (code: string) =>
    Object.assign(new Error("disk I/O error 0012345 /home/user/invoices.sqlite3"), { code })
  // Drizzle は、SQLiteの例外を、問い合わせの文と値を付けた例外で包むことがある。
  const wrapped = new Error("Failed query: insert … params: 0012345", {
    cause: failed("SQLITE_IOERR"),
  })
  expect(await reply(failed("SQLITE_BUSY"))).toEqual(unavailable)
  expect(await reply(wrapped)).toEqual(unavailable)
  expect(await reply(new Error("retry 0012345", { cause: wrapped }))).toEqual(unavailable)
  expect(log).not.toHaveBeenCalled()

  // 想定外の不具合は、発生した場所だけを端末に残す。
  const mistake = Object.assign(new TypeError("0012345 is not a function"), { params: ["0012345"] })
  expect(await reply(mistake)).toEqual({ status: 500, body: '{"error":"処理に失敗しました。"}' })
  expect(await reply("0012345")).toEqual({ status: 500, body: '{"error":"処理に失敗しました。"}' })
  const logged = log.mock.calls.flat().join("\n")
  expect(logged).toContain("api-request.test.ts")
  expect(logged).not.toContain("0012345")
  log.mockRestore()
})

test("使用中に台帳が消えたり壊れたりしても、作り直さずに知らせる", async () => {
  const { refusal, store } = startApi()
  const sidecars = ["-wal", "-shm"].map((suffix) => store.path + suffix)
  for (const path of [store.path, ...sidecars]) rmSync(path, { force: true })
  expect(await refusal(500, "GET", "/api/invoices")).toContain("保存先と空き容量")
  writeFileSync(store.path, "台帳ではないファイル".repeat(100))
  const reason = await refusal(500, "GET", "/api/invoices")
  expect(reason).toContain("保存先と空き容量")
  expect(reason).not.toContain(store.path)
})

test("Next.js の route handler は、最初の要求で起動時に指定した台帳を開く", async () => {
  const root = temporaryFolder()
  const database = join(root, "demo.sqlite3")
  for (const [name, value] of Object.entries({
    INVOICE_AGENT_ROOT: root,
    INVOICE_WEB_DEMO: "1",
    INVOICE_DEMO_DB: database,
    AI_PROVIDER: undefined,
    AI_MODEL: undefined,
  })) {
    vi.stubEnv(name, value)
  }
  onTestFinished(() => void vi.unstubAllEnvs())
  vi.resetModules()
  const route = await import("@/app/api/[[...path]]/route")
  expect(route.runtime).toBe("nodejs")

  // 台帳を開けなかった場合は、直した後の要求で開き直す。
  mkdirSync(database)
  const broken = await route.GET(toRequest("GET", "/api/invoices"))
  expect(broken.status).toBe(500)
  expect(await broken.text()).not.toContain(root)
  rmSync(database, { recursive: true })
  const listing = await route.GET(toRequest("GET", "/api/invoices"))
  expect(await listing.json()).toEqual(EMPTY)

  const client = { name: "株式会社サンプル", aliases: [], sender: null }
  const created = await route.POST(toRequest("POST", "/api/clients", client))
  expect(created.status).toBe(201)
  const { id, revision } = await created.json()
  const renamed = { ...client, aliases: ["サンプル"], revision }
  const updated = await route.PUT(toRequest("PUT", `/api/clients/${id}`, renamed))
  expect(await updated.json()).toEqual({ id, ...client, aliases: ["サンプル"], revision: 2 })

  for (const method of ["DELETE", "HEAD", "OPTIONS", "PATCH"] as const) {
    const plain = new Request(`${ORIGIN}/api/invoices`, { method })
    expect((await route[method](plain)).status, method).toBe(403)
    expect((await route[method](toRequest(method, "/api/invoices"))).status, method).toBe(501)
  }
})
