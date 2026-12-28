import { spawn } from "node:child_process"
import { Suspense } from "react"
import type { Batch, Client, Invoice, Listing } from "@invoice/schemas"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent, { type UserEvent } from "@testing-library/user-event"
import { onTestFinished, vi } from "vitest"

import { Desk } from "@/components/desk"

const nodeFetch = globalThis.fetch

interface Server {
  /** 原本フォルダに使う一時フォルダ。 */
  folder: string
  root: string
  /** 画面を通さずにAPIを呼ぶ。台帳の準備と結果の確認に使う。文字列はCSVとして送る。 */
  request: <T>(method: string, path: string, body?: unknown) => Promise<T>
  /** 画面から送った要求。「POST /api/import」の形式。 */
  sent: string[]
  /** 次の要求1回を、サーバーに届けずに失敗させる。after を渡すと、その回数だけ成功させた後にする。 */
  breakNext: (path: string, after?: number) => void
}

/** 一時台帳のサーバーを起動し、画面の fetch をつなぐ。テストが終わると台帳ごと消える。 */
export async function startServer(): Promise<Server> {
  const child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
    cwd: import.meta.dirname,
    stdio: ["pipe", "pipe", "inherit"],
  })
  const exited = new Promise((resolve) => child.once("exit", resolve))
  onTestFinished(async () => {
    child.stdin.end()
    await exited
  })
  const line = await new Promise<string>((resolve, reject) => {
    void exited.then((code) => reject(new Error(`テスト用サーバーが終了しました（${code}）`)))
    child.stdout.once("data", (data: Buffer) => resolve(data.toString()))
  })
  const { port, folder, root } = JSON.parse(line) as { port: number; folder: string; root: string }
  const base = `http://127.0.0.1:${port}`
  const sent: string[] = []
  const broken = new Map<string, number>()

  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.split("?")[0] ?? url
    sent.push(`${init.method ?? "GET"} ${path}`)
    const left = broken.get(path)
    if (left === 0) {
      broken.delete(path)
      throw new TypeError("fetch failed")
    }
    if (left) broken.set(path, left - 1)
    // jsdom の Blob と AbortSignal は Node.js の fetch に渡せないため、置き換える。
    const body = init.body instanceof Blob ? await init.body.arrayBuffer() : init.body
    const abort = new AbortController()
    init.signal?.addEventListener("abort", () => abort.abort())
    return nodeFetch(base + url, { ...init, body, signal: abort.signal })
  })

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const csv = typeof body === "string"
    const response = await nodeFetch(base + path, {
      method,
      headers: {
        "X-Invoice-Request": "1",
        "Content-Type": csv ? "text/csv" : "application/json",
      },
      body: csv ? body : body === undefined ? undefined : JSON.stringify(body),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(JSON.stringify(result))
    return result as T
  }
  return { folder, root, request, sent, breakNext: (path, after = 0) => broken.set(path, after) }
}

export function renderDesk(path: string) {
  window.history.replaceState(null, "", path)
  render(
    <Suspense>
      <Desk />
    </Suspense>
  )
  return userEvent.setup()
}

/** 指定したURLで画面を開き、一覧または詳細の読み込みを待つ。 */
export async function openDesk(path = "/") {
  const user = renderDesk(path)
  if (path === "/") await screen.findByRole("table", { name: "請求書一覧" })
  else await screen.findByRole("region", { name: "請求書詳細" })
  return user
}

export function listed(): string[] {
  const table = screen.getByRole("table", { name: "請求書一覧" })
  return within(table)
    .getAllByRole("link")
    .map((link) => link.textContent ?? "")
}

export async function dialog(name: string) {
  return within(await screen.findByRole("dialog", { name }))
}

export async function noDialog() {
  await waitFor(() => {
    if (screen.queryByRole("dialog")) throw new Error("ダイアログが開いています")
  })
}

/** 右上の「閉じる」で閉じる。処理中は押せないため、押せるようになるまで待つ。 */
export async function closeDialog(user: UserEvent) {
  const [close] = screen.getAllByRole("button", { name: "閉じる" })
  await waitFor(() => {
    if (!(close instanceof HTMLButtonElement) || close.disabled) throw new Error("処理中です")
  })
  await user.click(close as HTMLElement)
  await noDialog()
}

/** 1件目（株式会社サンプル、13,200円）を、画面を通さずに確認済みにする。 */
export async function approve(server: Server, id = 1, amount?: number) {
  const { revision, data } = await server.request<Invoice>("GET", `/api/invoices/${id}`)
  await server.request("PUT", `/api/invoices/${id}`, {
    revision,
    data,
    amount: amount ?? data.total,
    memo: "",
    approve: true,
  })
}

/** 確認済みか出力済みの請求書から、画面を通さずに全銀ファイルを作る。 */
export async function exportBatch(server: Server, ids: number[]) {
  const { invoices, clients } = await server.request<Listing>("GET", "/api/invoices")
  const rows = ids.map((id) => invoices.find((invoice) => invoice.id === id)!)
  const client = clients.find(({ id }) => id === rows[0]?.client_id)
  return server.request<Batch>("POST", "/api/batches", {
    items: rows.map(({ id, revision }) => ({ id, revision })),
    client_id: client?.id,
    client_revision: client?.revision,
    sender: client?.sender,
    transfer_date: "2028-02-29",
    confirmed: true,
    allow_reexport: true,
  })
}

/** 請求書の宛名を変え、下書きのまま保存する。登録していない宛名は未分類になる。 */
export async function readdress(server: Server, id: number, recipient: string) {
  const { revision, data, amount, memo } = await server.request<Invoice>(
    "GET",
    `/api/invoices/${id}`
  )
  await server.request("PUT", `/api/invoices/${id}`, {
    revision,
    data: { ...data, recipient },
    amount,
    memo,
    approve: false,
  })
}

/** 依頼人も顧客マスターも別の会社を登録し、2件目（有限会社みほん、55,000円）をその会社あてにする。 */
export async function addCompany(server: Server, change: Partial<Client> = {}) {
  const { clients } = await server.request<Listing>("GET", "/api/invoices")
  const client = await server.request<Client>("POST", "/api/clients", {
    name: "株式会社見本商事",
    aliases: [],
    sender: { ...clients[0]?.sender, name_kana: "ｶ)ﾐﾎﾝｼﾖｳｼﾞ", account_number: "0000002" },
    ...change,
  })
  await server.request(
    "POST",
    `/api/customers?version=0&client_id=${client.id}`,
    "顧客ID,顧客名,銀行コード,支店コード,口座種別,口座番号,口座名義カナ\n" +
      "M-001,有限会社みほん,0000,034,普通,0067890,ﾕ)ﾐﾎﾝ\n"
  )
  await readdress(server, 2, client.name)
  return client
}

export async function statuses(server: Server) {
  const { invoices } = await server.request<Listing>("GET", "/api/invoices")
  return Object.fromEntries(invoices.map((invoice) => [invoice.id, invoice.status]))
}
