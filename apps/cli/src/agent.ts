/** AIが画面を使わずに呼ぶコマンド。結果をJSONで返し、処理はMCPと同じ InvoiceTools に任せる。 */

import { InvoiceTools } from "@invoice/core/agent"
import { STATUS_LABELS } from "@invoice/core/list"
import { type Syntax, choice, flag, identifier, many, one, text } from "@invoice/mcp/arguments"
import { OUTPUT, openLedger, startServer, writeJson } from "@invoice/mcp/command"
import { TOOLS, type ToolName, call } from "@invoice/mcp/tools"

import { type Command, command, selectClient } from "./command.ts"

// 名前は InvoiceTools に渡す引数と同じにする。client だけは、ここで client_id に変える。
const CLIENT = {
  client_id: one("--client-id", identifier, { metavar: "N", help: "請求先のID" }),
  client: one("--client", text, { metavar: "NAME", help: "登録した会社名か別名" }),
}
const TARGET = {
  ...CLIENT,
  transfer_date: one("--date", text, {
    required: true,
    metavar: "YYYY-MM-DD",
    help: "振込指定日",
  }),
  invoice_ids: many("--ids", identifier, {
    extend: true,
    metavar: "N",
    help: "対象の請求書。省略はその会社の確認済みで、一度も出力していないものだけ",
  }),
}
const EITHER = { names: ["client_id", "client"] }
const ONE_COMPANY = { ...EITHER, required: true }

/** 成功なら標準出力に、保存できなければ標準エラーに、JSONを1つだけ書く。 */
function tool(
  name: ToolName,
  help: string,
  syntax: Pick<Syntax, "arguments" | "exclusive"> = { arguments: {} }
): Command {
  const { description } = TOOLS[name]
  return command(help, { ...syntax, description, strict: true }, (values, ledger) => {
    const { client, output_dir, ...options } = values
    const { store, settings } = openLedger(ledger)
    const tools = new InvoiceTools(
      store,
      settings,
      typeof output_dir === "string" ? output_dir : undefined
    )
    if (typeof client === "string") options.client_id = selectClient(store, client).id
    const given = Object.entries(options).filter(([, value]) => value !== undefined)
    const { message, ...result } = call(tools, name, Object.fromEntries(given))
    if (result.saved !== false) {
      writeJson(process.stdout, result)
      return 0
    }
    // 出力は記録済み。もう一度作らずに再取得できるよう、出力番号を不備と一緒に返す。
    writeJson(process.stderr, { error: message, code: "not_saved", ...result })
    return 1
  })
}

const MCP = "同じ操作をAIアプリに提供するMCPサーバーを、標準入出力で起動"

export const AGENT_COMMANDS: Record<ToolName | "mcp", Command> = {
  list_clients: tool("list_clients", "請求先のID・会社名・別名をJSONで返す"),
  list_invoice: tool("list_invoice", "請求書の一覧をJSONで返す", {
    arguments: {
      ...CLIENT,
      unassigned: flag("--unassigned", { help: "請求先が未分類の請求書だけ" }),
      status: one("--status", choice(Object.keys(STATUS_LABELS)), {
        metavar: `{${Object.keys(STATUS_LABELS).join(",")}}`,
        help: Object.entries(STATUS_LABELS)
          .map(([key, label]) => `${key} は${label}`)
          .join("、"),
      }),
      query: one("--query", text, {
        metavar: "TEXT",
        help: "請求元・請求番号・ファイル名などで検索",
      }),
    },
    exclusive: { names: [...EITHER.names, "unassigned"] },
  }),
  preview_zengin: tool(
    "preview_zengin",
    "1社分の全銀出力を検査してJSONで返す（ファイル作成なし）",
    { arguments: TARGET, exclusive: ONE_COMPANY }
  ),
  export_zengin: tool(
    "export_zengin",
    "検査した内容で全銀ファイルを作成し、請求書を出力済みにする",
    {
      arguments: {
        ...TARGET,
        preview_id: one("--preview-id", text, {
          required: true,
          metavar: "VALUE",
          help: "preview_zengin で返った値",
        }),
        confirmed: flag("--confirm", {
          required: true,
          help: "検査の結果が依頼と合うことを確認した",
        }),
        allow_reexport: flag("--allow-reexport", {
          help:
            "--ids で指定した出力済みの請求書も含める。前のファイルで振り込まれておらず、" +
            "未実行の振込予約も残っていないことを先に確かめる",
        }),
        ...OUTPUT,
      },
      exclusive: ONE_COMPANY,
    }
  ),
  list_exports: tool("list_exports", "作成済みの全銀ファイルの履歴をJSONで返す", {
    arguments: CLIENT,
    exclusive: EITHER,
  }),
  download_zengin: tool("download_zengin", "作成済みの全銀ファイルを履歴から保存する", {
    arguments: {
      batch_id: one("--batch-id", identifier, {
        required: true,
        metavar: "N",
        help: "list_exports で返った出力番号",
      }),
      ...OUTPUT,
    },
  }),
  mcp: command(
    MCP,
    { description: MCP, arguments: OUTPUT, strict: true },
    ({ output_dir }, ledger) => {
      startServer(ledger, output_dir)
      return 0
    }
  ),
}
