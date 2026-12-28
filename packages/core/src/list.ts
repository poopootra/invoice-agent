/** 請求書の一覧の絞り込み。画面、CLI、MCPで同じ結果になるよう、ここだけで定義する。ブラウザでも使う。 */

import { searchable, type Status, type Summary } from "@invoice/schemas"

export const STATUS_LABELS: Record<Status, string> = {
  draft: "要確認",
  approved: "確認済み",
  exported: "出力済み",
  paid: "支払い済み",
}

export interface ListFilter {
  /** 請求先の番号。null は未分類。 */
  client?: number | null | "all"
  status?: Status | "all"
  /** 請求元、請求先、宛名、ファイル名、請求番号のどれかに含まれる文字。 */
  query?: string
}

/** 条件に合う請求書を、受け取った順のまま新しい配列で返す。字幅と大文字・小文字は区別しない。 */
export function listInvoices(
  rows: Summary[],
  { client = "all", status = "all", query = "" }: ListFilter = {}
): Summary[] {
  const word = searchable(query).trim()
  return rows.filter(
    (row) =>
      (client === "all" || row.client_id === client) &&
      (status === "all" || row.status === status) &&
      [row.issuer, row.client_name, row.recipient, row.filename, row.invoice_number].some((value) =>
        searchable(value).includes(word)
      )
  )
}
