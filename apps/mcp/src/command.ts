/** CLIとMCPサーバーの起動で共通に使う、引数、台帳の選択、JSONでの応答。 */

import { InvoiceTools, describe, errorKind, type Problem } from "@invoice/core/agent"
import { loadSettings } from "@invoice/core/settings"
import { Store } from "@invoice/core/store"

import { UsageError, flag, location, one } from "./arguments.ts"
import { serve } from "./server.ts"

/** 使う台帳の指定。どちらも省くと、設定にある通常台帳を使う。 */
export interface Ledger {
  db?: string
  demo: boolean
}

export const LEDGER = {
  db: one("--db", location("データベースのパスを指定してください。"), {
    help: "SQLiteデータベースを指定",
  }),
  demo: flag("--demo", { help: "検証専用の台帳・架空の依頼人を使用" }),
}

export const OUTPUT = {
  output_dir: one("--output-dir", location("保存先のフォルダを指定してください。"), {
    metavar: "DIR",
    help: "全銀ファイルの保存先。省略は台帳と同じ階層の exports",
  }),
}

/**
 * pnpm はリポジトリの直下で実行するため、相対パスの基準を、利用者かAIアプリがいたフォルダに戻す。
 * そのままでは --db が別の場所を指し、空の台帳を新しく作ってしまう。
 *
 * script は package.json での名前。直接起動したときは、ほかの pnpm から引き継いだ値を使わない。
 */
export function enterCallerFolder(script: "cli" | "mcp"): void {
  const { npm_lifecycle_event, INIT_CWD } = process.env
  if (npm_lifecycle_event === script && INIT_CWD) process.chdir(INIT_CWD)
}

export function openLedger(ledger: Ledger) {
  const settings = loadSettings(ledger)
  const store = new Store(settings.database, { demo: settings.demo, sender: settings.sender })
  return { store, settings }
}

/** 台帳を開いてからMCPサーバーを起動する。開けなければ、接続を待たずに例外にする。 */
export function startServer(ledger: Ledger, outputDir?: string): void {
  const { store, settings } = openLedger(ledger)
  serve(new InvoiceTools(store, settings, outputDir))
}

export function writeJson(stream: NodeJS.WritableStream, value: object): void {
  stream.write(`${JSON.stringify(value)}\n`)
}

/** 利用者に伝える不備。想定外の例外は、種類だけを伝える。 */
export function explain(error: unknown): Problem {
  return (
    describe(error) ?? {
      error: `処理中に問題が発生しました。${errorKind(error)}`,
      code: "unexpected",
    }
  )
}

/** 失敗をJSON1行で標準エラーに書き、終了コードを返す。 */
export function reportFailure(error: unknown): number {
  if (error instanceof UsageError) {
    writeJson(process.stderr, {
      error: `コマンドの指定を確認してください。${error.message}`,
      code: "usage",
      usage: error.usage,
    })
    return 2
  }
  writeJson(process.stderr, explain(error))
  return 1
}
