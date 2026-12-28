/** 請求書デスクを、このPCの中だけで起動する。例: pnpm start --demo --port 8766 */

import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { connect, createServer, type AddressInfo } from "node:net"
import { constants } from "node:os"
import { resolve } from "node:path"
import { parseArgs } from "node:util"

import { describe, errorKind } from "@invoice/core/agent"
import { loadSettings } from "@invoice/core/settings"
import { Store } from "@invoice/core/store"
import { ValidationError } from "@invoice/schemas"

const HOST = "127.0.0.1"
const WEB = resolve(import.meta.dirname, "..")
const USAGE = `使い方  pnpm start [--demo | --db パス] [--port 番号]
        pnpm dev   [--demo | --db パス] [--port 番号]

  --demo       検証専用の台帳・架空の依頼人を使用
  --db パス    SQLiteデータベースを指定
  --port 番号  待ち受けるポート（既定は8765、0は空いている番号）`

class UsageError extends ValidationError {}

function readOptions() {
  let values
  try {
    ;({ values } = parseArgs({
      options: {
        dev: { type: "boolean", default: false },
        demo: { type: "boolean", default: false },
        db: { type: "string" },
        port: { type: "string", default: "8765" },
        help: { type: "boolean", short: "h", default: false },
      },
    }))
  } catch {
    throw new UsageError("起動時の指定を確認してください。")
  }
  const port = Number(values.port)
  if (!/^[0-9]+$/.test(values.port) || port > 65535) {
    throw new UsageError("ポートは0〜65535で指定してください。")
  }
  if (values.db === "") throw new UsageError("データベースのパスを指定してください。")
  if (values.demo && values.db !== undefined) {
    throw new UsageError("--demo と --db は同時に指定できません。")
  }
  return { ...values, port }
}

/** 台帳と設定の場所を環境変数で渡す。Next.js の中のAPIは、同じ値から設定を読み込む。 */
function configure({ demo, db }: { demo: boolean; db?: string }) {
  const { env } = process
  env.INVOICE_AGENT_ROOT = resolve(env.INVOICE_AGENT_ROOT || resolve(WEB, "../.."))
  env.INVOICE_WEB_DEMO = demo ? "1" : "0"
  // pnpm はリポジトリの直下で実行するため、相対パスは利用者がいたフォルダから解決する。
  if (db !== undefined) env.INVOICE_DB = resolve(env.INIT_CWD || process.cwd(), db)
  env.NEXT_TELEMETRY_DISABLED = "1"
}

/** 設定や台帳の誤りは、画面を開いてからではなく起動時に知らせる。以前の形式の台帳もここで移行する。 */
function checkLedger(demo: boolean) {
  const settings = loadSettings({ demo })
  new Store(settings.database, { demo: settings.demo, sender: settings.sender }).close()
}

function isListening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(port, HOST).once("error", () => done(false))
    socket.once("connect", () => {
      socket.destroy()
      done(true)
    })
  })
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer().once("error", fail)
    server.listen(0, HOST, () => {
      const { port } = server.address() as AddressInfo
      server.close(() => done(port))
    })
  })
}

async function main() {
  const { help, dev, demo, db, port: requested } = readOptions()
  if (help) return console.log(USAGE)

  if (!dev && !existsSync(resolve(WEB, ".next/BUILD_ID"))) {
    throw new ValidationError(
      "画面が作成されていません。次の2つを実行してから、もう一度起動してください。\n" +
        "  pnpm install --frozen-lockfile\n" +
        "  pnpm build"
    )
  }
  if (requested && (await isListening(requested))) {
    throw new ValidationError(
      `ポート${requested}は使用中です。起動中の請求書デスクを終了するか、--port で別の番号を指定してください。`
    )
  }
  // 台帳と全銀ファイルを、ほかの利用者から読めないようにする。
  process.umask(0o077)
  configure({ demo, db })
  checkLedger(demo)

  const port = requested || (await freePort())
  console.log(`請求書デスク   http://${HOST}:${port}/   終了は Ctrl+C`)
  const next = createRequire(import.meta.url).resolve("next/dist/bin/next")
  const child = spawn(
    process.execPath,
    [next, dev ? "dev" : "start", "--hostname", HOST, "--port", String(port)],
    { cwd: WEB, stdio: "inherit" }
  )
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal))
  }
  child.once("error", fail)
  child.once("exit", (code, signal) => {
    process.exitCode = code ?? 128 + constants.signals[signal ?? "SIGTERM"]
  })
}

function fail(error: unknown) {
  const problem = describe(error)?.error ?? `起動に失敗しました。${errorKind(error)}`
  console.error(`エラー　${problem}`)
  if (error instanceof UsageError) console.error(USAGE)
  process.exitCode = error instanceof UsageError ? 2 : 1
}

main().catch(fail)
