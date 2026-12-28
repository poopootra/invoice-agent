/**
 * 画面のテストに使う実サーバー。一時フォルダの検証用台帳だけを開き、AIには接続しない。
 *
 * 標準入力が閉じると終了し、台帳と原本を消す。
 */

import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type RequestListener } from "node:http"
import { registerHooks } from "node:module"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { buffer } from "node:stream/consumers"

import { loadSettings } from "@invoice/core/settings"
import { Store } from "@invoice/core/store"
import { fingerprint } from "@invoice/pdf"
import { ValidationError, type Data } from "@invoice/schemas"
import { loadSchema } from "@invoice/schemas/server"

const FIXTURES = resolve(import.meta.dirname, "../../../tests/fixtures")
const CUSTOMERS = `顧客ID,顧客名,銀行コード,支店コード,口座種別,口座番号,口座名義カナ
C-001,株式会社サンプル,0000,012,普通,0012345,ｶ)ｻﾝﾌﾟﾙ
C-002,有限会社みほん,0000,034,普通,0067890,ﾕ)ﾐﾎﾝ
`
const SAMPLE = JSON.parse(readFileSync(join(FIXTURES, "demo.json"), "utf8"))
const MIHON = {
  issuer: "有限会社みほん",
  invoice_number: "M-0002",
  issued_on: "2028-01-20",
  due_on: "2028-03-31",
  branch_code: "034",
  account_number: "0067890",
  account_holder_kana: "ﾕ)ﾐﾎﾝ",
  subtotal: 50000,
  tax: 5000,
  total: 55000,
  items: [],
  tax_breakdown: [],
}
/** 顧客マスターにない口座。 */
const UNKNOWN = {
  issuer: "見知らぬ商店",
  invoice_number: "X-0003",
  issued_on: null,
  due_on: null,
  account_number: "9999999",
  account_holder_kana: "ﾐｼﾗﾇｼﾖｳﾃﾝ",
  total: null,
  items: [],
  tax_breakdown: [],
}

/** 照合値がそれぞれ異なる原本を作る。2件目だけが2ページになる。 */
function pdf(number: number): Buffer {
  const content = readFileSync(join(FIXTURES, number === 2 ? "masked.pdf" : "demo.pdf"))
  return Buffer.concat([content, Buffer.from(`% copy ${number}\n`)])
}

/** AIの代わりに応答する。APIには、@invoice/ai の代わりにこのファイルを読み込ませる。 */
export async function extract(
  _pages: readonly Uint8Array[],
  _schema: object,
  { provider }: { provider: string }
): Promise<Data> {
  if (provider === "claude") throw new ValidationError("Claudeの応答を確認できませんでした。")
  return { ...SAMPLE, total: 13300, issuer: "株式会社サンプル 東京支店" }
}

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "@invoice/ai"
      ? { url: import.meta.url, shortCircuit: true }
      : next(specifier, context),
})

/** 一時フォルダに台帳と原本を用意し、画面が最初に読む請求書を3件登録する。 */
function prepare(root: string): string {
  const source = join(root, "原本")
  mkdirSync(join(source, "2月"), { recursive: true })
  // 実際の設定と台帳は読まない。
  for (const name of ["AI_PROVIDER", "AI_MODEL", "ANTIGRAVITY_MODE"]) delete process.env[name]
  Object.assign(process.env, {
    INVOICE_AGENT_ROOT: root,
    INVOICE_DEMO_DB: join(root, "ledger.sqlite3"),
    INVOICE_WEB_DEMO: "1",
  })
  const { database, schema_file, sender } = loadSettings({ demo: true })
  const store = new Store(database, { demo: true })
  const client = store.addClient({ name: SAMPLE.recipient, aliases: [], sender })
  store.importCustomers(client.id, Buffer.from(CUSTOMERS), 0)
  const schema = loadSchema(schema_file)
  for (const [index, change] of [{}, MIHON, UNKNOWN].entries()) {
    const number = index + 1
    const path = join(source, `請求書${number}.pdf`)
    const content = pdf(number)
    writeFileSync(path, content)
    const pages = number === 2 ? 2 : 1
    const data = { ...SAMPLE, ...change }
    store.add(path, fingerprint(content), pages, data, schema, "JSON取込")
  }
  // まだ登録していない原本。
  writeFileSync(join(source, "請求書4.pdf"), pdf(4))
  writeFileSync(join(source, "2月/請求書5.pdf"), pdf(5))
  return source
}

/** Next.js と同じく、要求を Request にして渡し、返った Response を送る。 */
function relayTo(respond: (request: Request) => Promise<Response>): RequestListener {
  return async (incoming, outgoing) => {
    const { method, url, headers, socket } = incoming
    const body = await buffer(incoming)
    const request = new Request(`http://127.0.0.1:${socket.localPort}${url}`, {
      method,
      headers: new Headers(headers as Record<string, string>),
      body: body.length ? body : undefined,
    })
    const response = await respond(request)
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    outgoing.end(Buffer.from(await response.arrayBuffer()))
  }
}

async function main() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invoice-desk-test-")))
  process.once("exit", () => rmSync(root, { recursive: true, force: true }))
  const folder = prepare(root)
  // AIを差し替え、台帳の場所を決めてから読み込む。
  const { respond } = await import("../server/desk")
  const server = createServer(relayTo(respond)).listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  console.log(JSON.stringify({ port, folder, root }))
  await once(process.stdin.resume(), "end")
  process.exit()
}

void main()
