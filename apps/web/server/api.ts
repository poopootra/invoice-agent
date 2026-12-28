import { resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { compare, ingest } from "@invoice/core/importer"
import { PROVIDERS, type Settings } from "@invoice/core/settings"
import type { Store } from "@invoice/core/store"
import { browseFolders, listPdfs, locatePdfs, sourceFolder } from "@invoice/pdf"
import { Conflict, LookupError, ValidationError, type ReadingResult } from "@invoice/schemas"
import { parseData, parseSchema } from "@invoice/schemas/server"

import { explain, json, readBody, readJson, send, type Body } from "./http"
import { isLocal, REFUSED } from "./local"

/** 操作する台帳と、起動したときの設定。 */
export interface Desk {
  store: Store
  settings: Settings
}

const CSV_LIMIT = 4 * 1024 * 1024
const CSV_TEMPLATE = "\ufeff顧客ID,顧客名,銀行コード,支店コード,口座種別,口座番号,口座名義カナ\r\n"

/** URLの番号。正確に表せない大きさでは別の番号に丸められるため、検索する前に断る。 */
function toNumber(digits: string): number {
  const number = Number(digits)
  if (Number.isSafeInteger(number)) return number
  throw new ValidationError("数値または入力データの構造を確認してください。")
}

function numberIn(query: URLSearchParams, name: string, message: string): number {
  const supplied = query.get(name) ?? ""
  if (!/^[0-9]+$/.test(supplied)) throw new ValidationError(message)
  return toNumber(supplied)
}

const clientId = (query: URLSearchParams) =>
  numberIn(query, "client_id", "請求先を選択してください。")

/** 本文の項目に過不足がないことを確かめる。値は、それを使う台帳の処理が検査する。 */
function expectOnly(body: Body, message: string, ...keys: string[]) {
  const supplied = new Set(Object.keys(body))
  if (supplied.size !== keys.length || !keys.every((key) => supplied.has(key))) {
    throw new ValidationError(message)
  }
}

/** 画面で選べるAIの送信先。設定中のものを先頭に置く。 */
function destinations(settings: Settings): Map<string, Settings> {
  const others = Object.keys(PROVIDERS).map((name) => settings.using(name))
  return new Map([settings, ...others].map((target) => [target.provider_label, target]))
}

/** 画面が見ている原本フォルダが、今も設定した場所にあることを確かめる。 */
function sourceRoot({ store }: Desk, { folder: shown }: Body): string {
  const folder = store.sourceDir()
  if (!folder) throw new ValidationError("最初に原本フォルダを設定してください。")
  if (shown !== folder) {
    throw new Conflict("原本フォルダが変更されています。もう一度PDFを選択してください。")
  }
  const root = sourceFolder(folder)
  if (root !== folder) {
    throw new Conflict("原本フォルダが移動しています。もう一度設定してください。")
  }
  return root
}

function listFiles(desk: Desk, body: Body): Response {
  const { path = "" } = body
  const files = listPdfs(sourceRoot(desk, body), path)
  const known = desk.store.registered(
    files.flatMap((file) => (file.error === undefined ? [file.digest] : []))
  )
  return json({
    files: files.map((file) => ({
      ...file,
      id: file.error === undefined ? (known[file.digest] ?? null) : null,
    })),
  })
}

/** CLIのimportと同じ処理を、照合済みの原本1件に行う。JSONとスキーマは本文で受け取る。 */
async function importPdf(desk: Desk, body: Body): Promise<Response> {
  const { store, settings } = desk
  const root = sourceRoot(desk, body)
  const { mode, provider, path, digest, extracted = null, schema = null } = body
  if (mode !== "manual" && mode !== "ai" && mode !== "json") {
    throw new ValidationError("手入力、AI読み取り、JSONの読み込みのいずれかを明示してください。")
  }
  if (mode === "ai" && provider !== settings.provider_label) {
    throw new Conflict("AIの送信先を確認するため画面を再読み込みしてください。")
  }
  if (typeof path !== "string" || resolve(path) !== path || typeof digest !== "string") {
    throw new ValidationError("取り込む原本を照合してください。")
  }
  const hasExtracted = extracted !== null
  if (hasExtracted !== (mode === "json")) {
    throw new ValidationError("JSONを読み込む場合だけ、抽出結果の内容を指定してください。")
  }
  if (
    (hasExtracted && typeof extracted !== "string") ||
    (schema !== null && typeof schema !== "string")
  ) {
    throw new ValidationError("JSONの内容を文字列で指定してください。")
  }
  const [id, created] = await ingest(store, settings, path, {
    mode,
    supplied: hasExtracted ? parseData(extracted) : undefined,
    schema: schema === null ? undefined : parseSchema(schema),
    expected_digest: digest,
    root,
  })
  return json({ id, created }, created ? 201 : 200)
}

const isId = (value: unknown): value is number => Number.isSafeInteger(value)
const isText = (value: unknown): value is string => typeof value === "string"

function isListOf<T>(value: unknown, check: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.length > 0 && value.every(check)
}

/** CLIのcompareと同じ追加読取。画面に出した送信先と異なる相手には送らない。 */
async function compareAll({ store, settings }: Desk, body: Body): Promise<Response> {
  const message = "読み取る請求書と送信先を選択してください。"
  expectOnly(body, message, "ids", "providers", "configured", "confirmed")
  const { ids, providers, configured, confirmed } = body
  if (!isListOf(ids, isId) || !isListOf(providers, isText)) throw new ValidationError(message)
  if (confirmed !== true) throw new ValidationError("画像の送信先を確認してください。")

  const known = destinations(settings)
  const labels = [...new Set(providers)]
  const targets = labels.flatMap((label) => known.get(label) ?? [])
  if (configured !== settings.provider_label || targets.length !== labels.length) {
    throw new Conflict("AIの設定が変わっています。画面を再読み込みして送信先を確認してください。")
  }
  const results: ReadingResult[] = []
  for (const target of targets) {
    for (const id of new Set(ids)) {
      let error: string | null = null
      try {
        await compare(store, target, id)
      } catch (problem) {
        error = explain(problem).message
      }
      results.push({ id, provider: target.provider_label, error })
    }
  }
  return json({ results })
}

/** 全銀ファイルの内容を検査する。確認済みと明示されたときだけ作成し、出力済みにする。 */
function exportBatch({ store, settings }: Desk, body: Body, commit: boolean): Response {
  if (commit && body.confirmed !== true) {
    throw new ValidationError("出力する内容を確認してください。")
  }
  const { items = [], sender = {}, transfer_date = "", client_id, client_revision } = body
  const result = store.batch({
    items,
    sender,
    transfer_date,
    newline: settings.newline,
    client_id,
    client_revision,
    commit,
    allow_reexport: body.allow_reexport === true,
  })
  return json(result, commit ? 201 : 200)
}

/** 1社分のCSVを検査する。検査したときの版を受け取った場合だけ、全件を置き換える。 */
async function importCustomers(
  { store }: Desk,
  request: Request,
  query: URLSearchParams,
  commit: boolean
): Promise<Response> {
  const id = clientId(query)
  const version = commit
    ? numberIn(query, "version", "CSVの内容を先に確認してください。")
    : undefined
  const csv = await readBody(request, "text/csv", CSV_LIMIT)
  return json(store.importCustomers(id, csv, version))
}

// URLの番号は {id} に置き換えて探す。{ と } はURLの中では符号化されるため、番号以外とは一致しない。
const READ: Record<
  string,
  (desk: Desk, query: URLSearchParams, ...ids: number[]) => Response | Promise<Response>
> = {
  "/api/source": ({ store }) => json({ folder: store.sourceDir() }),
  "/api/providers": ({ settings }) =>
    json({
      configured: settings.provider_label,
      providers: [...destinations(settings).keys()],
    }),
  "/api/invoices": ({ store, settings }) =>
    json({
      invoices: store.summaries(),
      clients: store.clients(),
      provider: settings.provider_label,
      demo: store.demo,
    }),
  "/api/invoices/{id}": ({ store }, _query, id) => json(store.get(id)),
  "/api/invoices/{id}/pages/{id}": async ({ store }, _query, id, page) =>
    send(await store.page(id, page), "image/png"),
  "/api/customers": ({ store }, query) => json({ customers: store.customers(clientId(query)) }),
  "/api/customers/template": () =>
    send(CSV_TEMPLATE, "text/csv; charset=utf-8", { download: "customers.csv" }),
  "/api/batches": ({ store, settings }) =>
    json({ history: store.history(), newline: settings.newline }),
  "/api/batches/{id}/file": ({ store }, _query, id) => {
    const [download, content] = store.download(id)
    return send(content, "application/octet-stream", { download })
  },
}

const CHANGE: Record<
  string,
  (desk: Desk, body: Body, ...ids: number[]) => Response | Promise<Response>
> = {
  "POST /api/clients": ({ store }, body) => {
    expectOnly(body, "請求先の登録項目を確認してください。", "name", "aliases", "sender")
    const { name, aliases, sender } = body
    return json(store.addClient({ name, aliases, sender }), 201)
  },
  "PUT /api/clients/{id}": ({ store }, body, id) => {
    const message = "請求先の登録項目を確認してください。"
    expectOnly(body, message, "name", "aliases", "sender", "revision")
    const { name, aliases, sender, revision } = body
    return json(store.updateClient(id, { name, aliases, sender, revision }))
  },
  "POST /api/source": ({ store }, { folder = "" }) => json({ folder: store.setSourceDir(folder) }),
  "POST /api/source/browse": (_desk, { folder = "" }) => json(browseFolders(folder)),
  "POST /api/source/resolve": (desk, body) => {
    const { entries = [] } = body
    return json({ files: locatePdfs(sourceRoot(desk, body), entries) })
  },
  "POST /api/source/files": listFiles,
  "POST /api/import": importPdf,
  "POST /api/compare": compareAll,
  "POST /api/invoices/{id}/compare": async ({ store, settings }, body, id) => {
    if (!isDeepStrictEqual(body, { provider: settings.provider_label })) {
      throw new ValidationError("画像の送信先を確認してください。")
    }
    await compare(store, settings, id)
    return json(store.get(id))
  },
  "POST /api/invoices/{id}/review": ({ store }, body, id) => {
    const message = "照合に必要な入力を確認してください。"
    expectOnly(body, message, "revision", "data", "amount", "memo")
    const { revision, data, amount, memo } = body
    return json(store.previewReview(id, { revision, data, amount, memo }))
  },
  "POST /api/invoices/{id}/status": ({ store }, body, id) => {
    const message = "変更するステータスと更新情報を確認してください。"
    expectOnly(body, message, "revision", "status")
    const { revision, status } = body
    return json(store.changeStatus(id, { revision, status }))
  },
  "PUT /api/invoices/{id}": ({ store }, body, id) => {
    const message = "更新項目を確認してください。"
    expectOnly(body, message, "revision", "data", "amount", "memo", "approve")
    const { revision, data, amount, memo, approve } = body
    return json(store.save(id, { revision, data, amount, memo, approve }))
  },
  "POST /api/batches/preview": (desk, body) => exportBatch(desk, body, false),
  "POST /api/batches": (desk, body) => exportBatch(desk, body, true),
}

async function dispatch(desk: Desk, request: Request): Promise<Response> {
  const { method, headers } = request
  const { pathname, searchParams: query } = new URL(request.url)
  // 画像とダウンロードはヘッダーを付けられないため、URLでも台帳を受け取る。
  const ledger = headers.get("x-invoice-ledger") || query.get("ledger")
  if (ledger && ledger !== (desk.store.demo ? "demo" : "normal")) {
    throw new Conflict("台帳が切り替わっています。画面を再読み込みしてください。")
  }

  const ids: string[] = []
  const path = pathname.replace(/(?<=\/)[0-9]+(?=\/|$)/g, (digits) => {
    ids.push(digits)
    return "{id}"
  })
  const route = `${method} ${path}`
  if (route === "POST /api/customers" || route === "POST /api/customers/preview") {
    return importCustomers(desk, request, query, path === "/api/customers")
  }
  if (method === "GET") {
    const read = READ[path]
    if (read) return read(desk, query, ...ids.map(toNumber))
  } else {
    // 本文に不備があれば、経路の有無より先に知らせる。
    const body = await readJson(request)
    const change = CHANGE[route]
    if (change) return change(desk, body, ...ids.map(toNumber))
  }
  throw new LookupError("指定した操作はありません。")
}

/** Request を受け取り Response を返す。画面のテストも、Next.js の route handler と同じこの処理を使う。 */
export function createApi(open: () => Desk) {
  return async (request: Request): Promise<Response> => {
    if (!isLocal(request)) return json({ error: REFUSED }, 403)
    if (!["GET", "POST", "PUT"].includes(request.method)) {
      return json({ error: "この操作には対応していません。" }, 501)
    }
    try {
      return await dispatch(open(), request)
    } catch (error) {
      const { message, status } = explain(error)
      return json({ error: message }, status)
    }
  }
}
