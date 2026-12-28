/** 人が端末で使うコマンド。結果は、1件ずつの短い文で返す。 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { compare, ingest } from "@invoice/core/importer"
import { STATUS_LABELS } from "@invoice/core/list"
import { PROVIDERS } from "@invoice/core/settings"
import { choice, flag, integer, location, many, one, text } from "@invoice/mcp/arguments"
import { type Ledger, explain, openLedger } from "@invoice/mcp/command"
import { pdfFiles } from "@invoice/pdf"
import { ValidationError } from "@invoice/schemas"
import { parseData } from "@invoice/schemas/server"

import { type Command, command, selectClient } from "./command.ts"

const WEB = path.resolve(import.meta.dirname, "../../web/scripts/serve.ts")
const PROVIDER_NAMES = Object.keys(PROVIDERS)

function yen(amount: number): string {
  return `${amount.toLocaleString("en-US")}円`
}

/** 指定されたファイルを読む。OSが返す文の代わりに、読めなかった場所を伝える。 */
function readFile(file: string): Buffer {
  try {
    return fs.readFileSync(file)
  } catch {
    throw new ValidationError(`ファイルを読み込めません。場所と権限を確認してください。${file}`)
  }
}

function readText(file: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFile(file))
  } catch (error) {
    if (error instanceof ValidationError) throw error
    throw new ValidationError(`文字コードをUTF-8にして保存してください。${file}`)
  }
}

/** 1件を処理して結果を書く。失敗は理由を伝え、残りを続けられるようにする。 */
async function attempt(label: string, run: () => Promise<string>): Promise<boolean> {
  try {
    console.log(await run())
    return true
  } catch (error) {
    console.error(`${label}  失敗  ${explain(error).error}`)
    return false
  }
}

/** 画面のサーバーを起動し、終わるまで待つ。台帳とポートの検査は、起動する側に任せる。 */
function serve(port: number | undefined, { db, demo }: Ledger): Promise<number> {
  const options = [
    ...(demo ? ["--demo"] : []),
    ...(db === undefined ? [] : ["--db", path.resolve(db)]),
    ...(port === undefined ? [] : ["--port", String(port)]),
  ]
  const child = spawn(process.execPath, [...process.execArgv, WEB, ...options], {
    cwd: path.dirname(WEB),
    stdio: "inherit",
  })
  // 終了の合図を伝え、片付けが済むまで待つ。
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal))
  }
  return new Promise((done, fail) => {
    child.once("error", fail)
    child.once("exit", (code, signal) => {
      done(code ?? 128 + os.constants.signals[signal ?? "SIGTERM"])
    })
  })
}

export const DESK_COMMANDS: Record<string, Command> = {
  serve: command(
    "ローカルの確認・編集画面を起動",
    { arguments: { port: one("--port", integer, { help: "待ち受けるポート。省略は8765" }) } },
    ({ port }, ledger) => serve(port, ledger)
  ),

  import: command(
    "PDFまたはフォルダを取り込む",
    {
      arguments: {
        source: one("source", location("PDFまたはフォルダを指定してください。"), {
          required: true,
        }),
        schema: one("--schema", text, { help: "この取り込みだけのJSON Schema" }),
        ai: flag("--ai", { help: "設定済みAIにページ画像を送り抽出" }),
        manual: flag("--manual", { help: "原本パスを登録して後で手入力" }),
        from_json: one("--from-json", text, { help: "別途抽出したJSONをPDF1件に紐付ける" }),
      },
      exclusive: { names: ["ai", "manual", "from_json"], required: true },
    },
    async ({ source, schema, ai, from_json }, ledger) => {
      const { store, settings: base } = openLedger(ledger)
      const settings = schema === undefined ? base : base.with({ schema_file: schema })
      const files = pdfFiles(source)
      if (from_json !== undefined && files.length !== 1) {
        throw new ValidationError("--from-json ではPDFを1件指定してください。")
      }
      const options =
        from_json === undefined
          ? { mode: ai ? ("ai" as const) : ("manual" as const) }
          : { mode: "json" as const, supplied: parseData(readText(from_json)) }
      if (ai) console.log(`${settings.provider_label} で抽出します（入力 ${files.length} 件）。`)
      let failed = false
      for (const file of files) {
        const name = path.basename(file)
        const done = await attempt(name, async () => {
          const [id, created] = await ingest(store, settings, file, options)
          return `#${id} ${created ? "要確認" : "取込済み"}  ${name}`
        })
        failed ||= !done
      }
      return failed ? 1 : 0
    }
  ),

  compare: command(
    "原本のページをAIで追加読取し画面で比較する",
    {
      arguments: {
        ids: many("--ids", integer, { required: true }),
        providers: many("--providers", choice(PROVIDER_NAMES), {
          metavar: `{${PROVIDER_NAMES.join(",")}}`,
          help: "指定したAIにページ画像を送る。省略時は.envの1社のみ",
        }),
      },
    },
    async ({ ids, providers }, ledger) => {
      const { store, settings } = openLedger(ledger)
      let failed = false
      for (const provider of new Set(providers ?? [settings.provider])) {
        const target = settings.using(provider)
        for (const id of new Set(ids)) {
          console.log(`#${id}  ${target.provider_label}  追加読取中`)
          const done = await attempt(`#${id}`, async () => {
            await compare(store, target, id)
            return `#${id}  比較結果を保存しました。`
          })
          failed ||= !done
        }
      }
      return failed ? 1 : 0
    }
  ),

  customers: command(
    "1社分の顧客マスターCSVの全件置換を検査",
    {
      arguments: {
        csv: one("csv", text, { required: true }),
        client: one("--client", text, {
          metavar: "会社名",
          help: "請求先の会社名か別名。省略は登録が1社だけのとき",
        }),
        apply: flag("--apply", { help: "検査後に全件を置換して請求書を再照合" }),
      },
    },
    ({ csv, client: name, apply }, ledger) => {
      const { store } = openLedger(ledger)
      const client = selectClient(store, name)
      const content = readFile(csv)
      const summary = store.importCustomers(client.id, content)
      console.log(
        `請求先　${client.name}\n顧客口座 ${summary.previous}件 → ${summary.count}件  ` +
          `照合成功 ${summary.matched}件  警告 ${summary.alerts}件  再確認 ${summary.reset}件`
      )
      if (apply) store.importCustomers(client.id, content, summary.version)
      console.log(
        apply ? "マスターを更新しました。" : "プレビューのみ。--apply を指定すると反映します。"
      )
      return 0
    }
  ),

  list: command("請求書の状態と金額を確認", { arguments: {} }, (_, ledger) => {
    for (const row of openLedger(ledger).store.summaries()) {
      const amount = row.total === null ? "未入力" : yen(row.total)
      const company = row.client_name ?? "未分類"
      console.log(
        `#${row.id}  ${STATUS_LABELS[row.status]}  ${company}  ${amount}  ${row.filename}`
      )
    }
    return 0
  }),

  show: command(
    "現在の構造化データをJSONで標準出力",
    { arguments: { id: one("id", integer, { required: true }) } },
    ({ id }, ledger) => {
      console.log(JSON.stringify(openLedger(ledger).store.get(id).data, null, 2))
      return 0
    }
  ),

  check: command(
    "同じ請求先の確認済み・出力済みを出力前に検査（ファイル作成なし）",
    {
      arguments: {
        ids: many("--ids", integer, { required: true }),
        date: one("--date", text, { required: true, help: "振込指定日 YYYY-MM-DD" }),
      },
    },
    ({ ids, date }, ledger) => {
      const { store, settings } = openLedger(ledger)
      const invoices = ids.map((id) => store.get(id))
      const client = store.clients().find(({ id }) => id === invoices[0]?.client_id)
      if (!client) throw new ValidationError(`請求書 #${ids[0]} の請求先は未分類です。`)
      const { count, total, bytes, reexport_count } = store.batch({
        items: invoices.map(({ id, revision }) => ({ id, revision })),
        sender: client.sender,
        transfer_date: date,
        newline: settings.newline,
        client_id: client.id,
        client_revision: client.revision,
      })
      const again = reexport_count ? `  うち再出力 ${reexport_count}件` : ""
      console.log(
        `検査完了  ${date}  ${client.name}  ${count}件  ${yen(total)}  ${bytes}バイト${again}`
      )
      return 0
    }
  ),
}
