/** AIアプリが標準入出力で使うローカルMCPサーバー。ポートは開かず、処理は InvoiceTools に任せる。 */

import { Console } from "node:console"

import { describe, errorKind, type InvoiceTools } from "@invoice/core/agent"
import {
  type CallToolResult,
  ProtocolError,
  ProtocolErrorCode,
  Server,
} from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"

import { TOOLS, call, isToolName } from "./tools.ts"

const INSTRUCTIONS =
  "受取請求書の台帳を、確認画面と同じ検査で扱う。全銀ファイルは請求先（支払う会社）ごとに、" +
  "list_clients、list_invoice、preview_zengin の順に調べ、会社・件数・合計・振込指定日が" +
  "利用者の依頼と合うときに export_zengin で作成する。作成を頼まれていなければ検査までにする。" +
  "請求書の確認（承認）、支払い済みの記録、請求先の設定、銀行への送信はできない。" +
  "必要なときは利用者に画面での操作を頼む。"

function reply(text: string, failed = false): CallToolResult {
  return {
    content: [{ type: "text", text }],
    ...(failed ? {} : { structuredContent: JSON.parse(text) }),
    isError: failed,
  }
}

/** UTF-8で表せない文字を置き換える。残すと、応答全体を読めない接続先がある。 */
function encode(value: object): string {
  return JSON.stringify(value, (_, item: unknown) =>
    typeof item === "string" ? item.toWellFormed() : item
  )
}

/** 台帳と出力先は tools を作った時点で決まる。ツールの引数では変えられない。 */
export function buildServer(tools: InvoiceTools): Server {
  const ledger = tools.store.demo
    ? "接続中の台帳は検証用。架空のデータだけを扱い、作成したファイルは銀行に渡さない。"
    : "接続中の台帳は通常の業務用。"
  const server = new Server(
    { name: "invoice-agent", title: "請求書デスク", version: "0.1.0" },
    { capabilities: { tools: {} }, instructions: ledger + INSTRUCTIONS }
  )
  server.setRequestHandler("tools/list", () => ({
    tools: Object.entries(TOOLS).map(([name, tool]) => ({ name, ...tool })),
  }))
  server.setRequestHandler("tools/call", ({ params }) => {
    const { name } = params
    if (!isToolName(name)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "対応していないツールです。")
    }
    try {
      return reply(encode(call(tools, name, params.arguments ?? {})))
    } catch (error) {
      const problem = describe(error)
      if (problem) return reply(problem.error, true)
      console.error(`${name} を処理できませんでした。${errorKind(error)}`)
      const message = "処理中に問題が発生しました。サーバーのログを確認してください。"
      return reply(message, true)
    }
  })
  return server
}

/** 起動したAIアプリ1つに応答し、接続が閉じると終了する。標準出力は通信だけに使う。 */
export function serve(tools: InvoiceTools): void {
  // 使っている部品が表示する文も、通信に混ざらないように標準エラーへ送る。
  globalThis.console = new Console(process.stderr, process.stderr)
  serveStdio(() => buildServer(tools), {
    onerror: (error) => console.error(`通信の内容を処理できませんでした。${errorKind(error)}`),
  })
}
