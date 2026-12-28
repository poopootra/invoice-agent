/** AIに公開する6つの操作の定義。引数はこの定義で検査し、処理は InvoiceTools に任せる。 */

import type { InvoiceTools } from "@invoice/core/agent"
import { STATUS_LABELS } from "@invoice/core/list"
import { ValidationError } from "@invoice/schemas"

type TypeName = "array" | "boolean" | "integer" | "null" | "string"

/** 引数1つ分のJSON Schema。default のない引数は必須。 */
type Argument = {
  type: TypeName | TypeName[]
  description?: string
  default?: null | boolean
  minimum?: number
  minItems?: number
  items?: Argument
}

/** 引数か結果。どちらもJSONのオブジェクトにできる。 */
type Values = Record<string, unknown>

/** 書き込みの有無、上書きの有無、繰り返しても結果が変わらないか。 */
interface Hints {
  readOnlyHint: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
}

interface Tool {
  title: string
  description: string
  inputSchema: {
    type: "object"
    properties: Record<string, Argument>
    required: string[]
    unevaluatedProperties: false
  }
  annotations: Hints & { openWorldHint: false }
}

function tool(
  title: string,
  description: string,
  hints: Hints,
  properties: Record<string, Argument> = {}
): Tool {
  return {
    title,
    description,
    inputSchema: {
      type: "object",
      properties,
      required: Object.keys(properties).filter((name) => !("default" in properties[name]!)),
      // additionalProperties に真偽値があると、Google のSDKはツールを変換できない。
      unevaluatedProperties: false,
    },
    annotations: { openWorldHint: false, ...hints },
  }
}

function optional(spec: Argument & { type: TypeName }): Argument {
  return { ...spec, type: [spec.type, "null"], default: null }
}

const READ_ONLY: Hints = { readOnlyHint: true }
const ID = { type: "integer", minimum: 1 } as const
const CLIENT_ID: Argument = { ...ID, description: "請求先のID（整数）。list_clients の id。" }
const ANY_CLIENT_ID = optional({
  ...ID,
  description: "請求先のID（整数）。省略はすべての会社。",
})
const TRANSFER_DATE: Argument = {
  type: "string",
  description: "振込指定日。YYYY-MM-DD 形式の文字列。",
}
const INVOICE_IDS = optional({
  type: "array",
  items: ID,
  minItems: 1,
  description:
    "対象を絞るときの請求書ID（整数の配列）。省略すると、その請求先の確認済みで、" +
    "一度も出力していない請求書だけが対象になる。空の配列は指定できない。",
})
const STATUSES = Object.entries(STATUS_LABELS).map(([key, label]) => `${key} は${label}`)

export const TOOLS = {
  list_clients: tool(
    "請求先の一覧",
    "請求先（支払う会社）のID、会社名、別名、状態ごとの請求書の件数を返す。" +
      "approved_unexported_amount は、一度も出力していない確認済みの振込額の合計。" +
      "sender_configured が false の会社は依頼人が未設定で、全銀ファイルを作成できない。" +
      "参照だけで、台帳は変わらない。",
    READ_ONLY
  ),
  list_invoice: tool(
    "請求書の一覧",
    "請求書を請求先・状態・語句で絞り込んで返す。amount は振込額、total は請求額、" +
      "batch_id は最後の出力番号で、null なら一度も出力していない。口座番号は返さない。" +
      "参照だけで、台帳は変わらない。",
    READ_ONLY,
    {
      client_id: ANY_CLIENT_ID,
      status: optional({
        type: "string",
        description: `状態。${STATUSES.join("、")}。省略はすべて。`,
      }),
      unassigned: {
        type: "boolean",
        default: false,
        description: "true（真偽値）なら、請求先が未分類の請求書だけを返す。",
      },
      query: optional({
        type: "string",
        description: "請求元、宛名、請求番号、ファイル名などに含まれる文字列。",
      }),
    }
  ),
  preview_zengin: tool(
    "全銀出力の検査",
    "1社分の全銀出力を検査し、作成に使う preview_id と、会社、対象、件数、合計を返す。" +
      "total は振込額の合計、reexport_count は出力したことのある請求書の件数、" +
      "excluded_counts は同じ会社で対象に入れなかった件数。明細の amount（振込額）と " +
      "invoice_total（請求額）に差がある請求書は、利用者に伝える。" +
      "ファイルは作らず、台帳も変わらない。",
    READ_ONLY,
    { client_id: CLIENT_ID, transfer_date: TRANSFER_DATE, invoice_ids: INVOICE_IDS }
  ),
  export_zengin: tool(
    "全銀ファイルの作成",
    "全銀ファイルを新しく作成して保存し、対象の請求書を出力済みに変え、出力履歴に残す。" +
      "利用者が作成を頼んでいないときは呼ばない。銀行への送信や振り込みはしない。" +
      "preview_zengin と同じ請求先・振込指定日・請求書IDと、返された preview_id を指定する。" +
      "saved が false なら、出力は記録済みで保存だけに失敗している。もう一度作成せず、" +
      "batch_id を download_zengin に渡して保存する。応答を受け取れなかったときも、" +
      "作り直す前に list_exports で履歴を確かめる。",
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    {
      client_id: CLIENT_ID,
      transfer_date: TRANSFER_DATE,
      preview_id: {
        type: "string",
        description: "直前の preview_zengin が返した preview_id（文字列）。",
      },
      confirmed: {
        type: "boolean",
        description:
          "検査で返った会社・件数・合計・振込指定日が、利用者の依頼と合うことを" +
          "確かめたときだけ true（真偽値）にする。",
      },
      invoice_ids: INVOICE_IDS,
      allow_reexport: {
        type: "boolean",
        default: false,
        description:
          "出力したことのある請求書を作り直すときだけ true（真偽値）にする。" +
          "invoice_ids での指定も必要。二重振込を防ぐため、前のファイルで振り込まれて" +
          "おらず、未実行の振込予約も残っていないことを、先に利用者に確かめる。",
      },
    }
  ),
  list_exports: tool(
    "全銀出力の履歴",
    "作成済みの全銀ファイルの履歴を新しい順に返す。会社名、請求書、金額は出力した時点の記録。" +
      "参照だけで、ファイルも台帳も変わらない。",
    READ_ONLY,
    { client_id: ANY_CLIENT_ID }
  ),
  download_zengin: tool(
    "作成済みファイルの再取得",
    "出力履歴に残る全銀ファイルを、作り直さずに保存し、その場所を返す。created が false でも" +
      "成功で、同じ内容のファイルが保存済みだったことを表す。別の内容のファイルは上書きしない。" +
      "請求書の状態と履歴は変わらない。",
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    { batch_id: { ...ID, description: "出力番号（整数）。list_exports の batch_id。" } }
  ),
} satisfies Record<string, Tool>

export type ToolName = keyof typeof TOOLS

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOLS, name)
}

/** 小数や真偽値を番号とみなさず、文字列を数値に変換しない。 */
function accepts(spec: Argument, value: unknown): boolean {
  const types = [spec.type].flat()
  if (value === null) return types.includes("null")
  if (typeof value === "number") {
    return types.includes("integer") && Number.isInteger(value) && value >= (spec.minimum ?? value)
  }
  if (Array.isArray(value)) {
    const { items, minItems = 0 } = spec
    return (
      types.includes("array") &&
      value.length >= minItems &&
      (!items || value.every((item) => accepts(items, item)))
    )
  }
  return types.some((type) => type === typeof value)
}

/** 公開した定義どおりの引数だけを通す。型を変換したり、余分な引数を無視したりしない。 */
function check(name: ToolName, given: Values): void {
  const { properties, required } = TOOLS[name].inputSchema
  const expected = new Map(Object.entries(properties))
  const problems = [
    ...Object.keys(given)
      .filter((key) => !expected.has(key))
      .map((key) => `${key} は指定できません。`),
    ...required
      .filter((key) => !Object.hasOwn(given, key))
      .map((key) => `${key} を指定してください。`),
  ]
  for (const [key, value] of Object.entries(given)) {
    const spec = expected.get(key)
    if (spec && !accepts(spec, value)) {
      problems.push(`${key} の値を確認してください。${spec.description}`)
    }
  }
  if (problems.length) throw new ValidationError(problems.join(" "))
}

const RUN: Record<ToolName, (tools: InvoiceTools, given: Values) => Values> = {
  list_clients: (tools) => tools.listClients(),
  list_invoice: (tools, given) => tools.listInvoice(given),
  preview_zengin: (tools, { client_id, transfer_date, invoice_ids }) =>
    tools.previewZengin({ client_id, transfer_date, invoice_ids }),
  export_zengin: (tools, { client_id, transfer_date, preview_id, confirmed, ...options }) =>
    tools.exportZengin({ client_id, transfer_date, preview_id, confirmed, ...options }),
  list_exports: (tools, { client_id }) => tools.listExports(client_id),
  download_zengin: (tools, { batch_id }) => tools.downloadZengin(batch_id),
}

export function call(tools: InvoiceTools, name: ToolName, given: Values): Values {
  check(name, given)
  return RUN[name](tools, given)
}
