/** APIのテストで共有する、空の検証用台帳、原本の準備、要求の送り方。AIには接続しない。 */

import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import * as ai from "@invoice/ai"
import { loadSettings } from "@invoice/core/settings"
import { Store } from "@invoice/core/store"
import type { Client, PdfEntry, SourceFile } from "@invoice/schemas"
import { expect, onTestFinished, vi } from "vitest"

import { createApi, type Desk } from "@/server/api"

vi.mock("@invoice/ai", () => ({ extract: vi.fn() }))

/** AIの応答。テストごとに指定し、指定しなければ何も読み取らない。 */
export const extract = vi.mocked(ai.extract)

const PROJECT = resolve(import.meta.dirname, "../../..")
export const DEMO_PDF = join(PROJECT, "tests/fixtures/demo.pdf")
export const MASKED_PDF = join(PROJECT, "tests/fixtures/masked.pdf")
export const DEMO_JSON = readFileSync(join(PROJECT, "tests/fixtures/demo.json"), "utf8")
export const DEMO_CSV = readFileSync(join(PROJECT, "examples/customers.demo.csv"))
export const CLIENT = "株式会社見本商事"
export const SENDER = {
  client_code: "0000000000",
  name_kana: "ﾃｽﾄ ｿｳｷﾝﾌｶ",
  bank_code: "0000",
  branch_code: "000",
  account_type: "1",
  account_number: "0000000",
}
/** 画面を開いたときのアドレス。 */
export const ORIGIN = "http://127.0.0.1:8765"

type Headers = Record<string, string | undefined>

/** 画面と同じヘッダーを付けた要求。文字列とバイト列はそのまま、ほかの本文はJSONで送る。 */
export function toRequest(method: string, path: string, body?: unknown, headers: Headers = {}) {
  const raw = typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body)
  const content = raw === undefined ? undefined : Buffer.from(raw)
  const all: Headers = {
    Host: new URL(ORIGIN).host,
    ...(method !== "GET" && { "X-Invoice-Request": "1" }),
    ...(content && {
      "Content-Type": "application/json",
      "Content-Length": String(content.byteLength),
    }),
    ...headers,
  }
  const given = Object.entries(all).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, value] as [string, string]]
  )
  return new Request(ORIGIN + path, { method, headers: given, body: content })
}

export interface Imported {
  id: number
  created: boolean
}

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex")
}

/** ブラウザで選んだPDFの照合用の値。 */
export function entryOf(relative: string, path: string): PdfEntry {
  const pdf = readFileSync(path)
  return { relative, size: pdf.byteLength, digest: sha256(pdf) }
}

/** テストが終わると消える、シンボリックリンクを含まない場所のフォルダ。 */
export function temporaryFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "invoice-api-test-")))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** 空の検証用台帳を開いたAPI。応答は、Next.js の route handler と同じ処理が返す。 */
export function startApi() {
  extract.mockReset()
  const root = temporaryFolder()
  const source = join(root, "請求書")
  mkdirSync(source)
  // 実際の設定と台帳は読まない。
  const settings = loadSettings({ demo: true, root }).with({
    database: join(root, "demo.sqlite3"),
    provider: "chatgpt",
    model: "",
    antigravity_mode: "cli",
  })
  const store = new Store(settings.database, { demo: true })
  const desk: Desk = { store, settings }
  const respond = createApi(() => desk)

  const send = (...request: Parameters<typeof toRequest>) => respond(toRequest(...request))

  /** 指定したステータスで返ったJSON。 */
  async function answer<T>(status: number, ...request: Parameters<typeof toRequest>): Promise<T> {
    const response = await send(...request)
    const content = await response.text()
    expect(response.status, content.slice(0, 300)).toBe(status)
    expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8")
    return JSON.parse(content) as T
  }
  const get = <T>(path: string) => answer<T>(200, "GET", path)
  const post = <T>(path: string, body: unknown) => answer<T>(200, "POST", path, body)
  const put = <T>(path: string, body: unknown) => answer<T>(200, "PUT", path, body)
  const sendCsv = <T>(path: string, content: Uint8Array) =>
    answer<T>(200, "POST", path, content, { "Content-Type": "text/csv" })

  /** 指定したステータスで断られた理由。 */
  async function refusal(status: number, ...request: Parameters<typeof toRequest>) {
    const { error } = await answer<{ error: string }>(status, ...request)
    return error
  }

  const addClient = (name = CLIENT, change: Partial<Client> = {}) =>
    answer<Client>(201, "POST", "/api/clients", { name, aliases: [], sender: SENDER, ...change })

  const setSource = (folder: string) => post<{ folder: string }>("/api/source", { folder })

  /** PDFを原本フォルダに置き、ブラウザで選んだときと同じ照合を済ませた、取り込みの内容。 */
  async function resolvePdf(relative: string, fixture = DEMO_PDF) {
    const path = join(source, relative)
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(fixture, path)
    const { folder } = await setSource(source)
    const entry = entryOf(relative, path)
    const { files } = await post<{ files: SourceFile[] }>("/api/source/resolve", {
      folder,
      entries: [entry],
    })
    expect(files).toEqual([{ relative, path, digest: entry.digest }])
    return { folder, path, digest: entry.digest, mode: "manual" }
  }

  /** 手入力用に登録した請求書の番号。 */
  async function importPdf(relative: string, fixture = DEMO_PDF) {
    const body = await resolvePdf(relative, fixture)
    const created = await answer<Imported>(201, "POST", "/api/import", body)
    expect(created.created).toBe(true)
    return created.id
  }

  return {
    root,
    source,
    store,
    desk,
    send,
    answer,
    get,
    post,
    put,
    sendCsv,
    refusal,
    addClient,
    setSource,
    resolvePdf,
    importPdf,
  }
}
