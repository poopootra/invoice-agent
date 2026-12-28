import { listInvoices, type ListFilter } from "@invoice/core/list"
import type { Client, Sender, Summary } from "@invoice/schemas"

export type SortKey = "issuer" | "issued_on" | "due_on" | "total" | "amount"

export interface ListView extends Required<ListFilter> {
  sort: { key: SortKey; descending: boolean } | null
}

export const DEFAULT_VIEW: ListView = { query: "", status: "all", client: "all", sort: null }

const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" })

/** 検索と請求先で絞り込む。状態ごとの件数は、この結果から数える。 */
export function searchRows(rows: Summary[], { query, client }: ListView): Summary[] {
  return listInvoices(rows, { query, client })
}

export interface ClientGroup {
  id: number | null
  name: string
  rows: Summary[]
}

/** 請求先ごとにまとめる。未分類は支払いに進めないため、見落とさないよう先頭に置く。 */
export function groupRows(rows: Summary[]): ClientGroup[] {
  return [...Map.groupBy(rows, (row) => row.client_id)]
    .map(([id, rows]) => ({ id, name: rows[0]?.client_name ?? "未分類", rows }))
    .sort(
      (a, b) =>
        Number(a.id !== null) - Number(b.id !== null) ||
        collator.compare(a.name, b.name) ||
        Number(a.id) - Number(b.id)
    )
}

/** 画面に並ぶ順の行。請求先でまとめた中を並べ替える。 */
export function visibleRows(rows: Summary[], view: ListView): Summary[] {
  const found = listInvoices(rows, view)
  const { sort } = view
  if (sort) {
    found.sort((a, b) => {
      const x = a[sort.key]
      const y = b[sort.key]
      // 未入力は昇順・降順のどちらでも末尾に置く。
      if (x === null || y === null) return Number(x === null) - Number(y === null)
      const order =
        typeof x === "number" && typeof y === "number"
          ? x - y
          : collator.compare(String(x), String(y))
      return sort.descending ? -order : order
    })
  }
  return groupRows(found).flatMap((group) => group.rows)
}

/**
 * 読み上げで行を区別する名前。請求元と番号が同じでも、請求先が違えば別の支払いになる。
 * 請求先まで同じ請求書は、取り込み番号も付けて見分ける。
 */
export function rowNames(rows: Summary[]): Map<number, { name: string; duplicate: boolean }> {
  const base = (row: Summary) =>
    [
      row.issuer ?? row.filename,
      row.invoice_number ?? "番号なし",
      row.client_name ?? `未分類 ${row.recipient ?? "宛名なし"}`,
    ].join("　")
  const counts = Map.groupBy(rows, base)
  return new Map(
    rows.map((row) => {
      const name = base(row)
      const duplicate = (counts.get(name)?.length ?? 0) > 1
      return [row.id, { name: duplicate ? `${name}　#${row.id}` : name, duplicate }]
    })
  )
}

/** 昇順 → 降順 → 取り込み順 */
export function nextSort(sort: ListView["sort"], key: SortKey): ListView["sort"] {
  if (sort?.key !== key) return { key, descending: false }
  return sort.descending ? null : { key, descending: true }
}

/** 選んだ請求書の番号と、選んだ時の版。AI追加読み取りと全銀出力で共用する。 */
export type Selection = ReadonlyMap<number, number>

/** 選んだ時から変わっていない行。変更された行は、金額や振込先を見直すまで対象にしない。 */
export function selectedRows(rows: Summary[], selection: Selection): Summary[] {
  return rows.filter((row) => selection.get(row.id) === row.revision)
}

export function sumOf(rows: Summary[], key: "total" | "amount"): number {
  return rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)
}

/** 依頼人を登録済みで、全銀ファイルを作れる請求先。 */
export type Payer = Client & { sender: Sender }

type ExportCheck =
  | { payer: Payer; problem?: undefined; unset?: undefined }
  | {
      payer?: undefined
      /** 全銀出力できない理由。 */
      problem: string
      /** 設定で依頼人を登録すると出力できる請求先。 */
      unset?: Client
    }

/** 2社以上、または請求先が決まった請求書と未分類が混ざっている。 */
export function isMixed(rows: Summary[]): boolean {
  return rows.some((row) => row.client_id !== rows[0]?.client_id)
}

/** 全銀ファイルは1社ずつ、確認済みか出力済みの請求書だけから作る。 */
export function exportCheck(rows: Summary[], clients: Client[]): ExportCheck {
  if (!rows.length) return { problem: "請求書を選択してください。" }
  if (rows.some((row) => row.client_id === null)) {
    return { problem: "未分類の請求書があるため、全銀出力できません。" }
  }
  if (isMixed(rows)) return { problem: "全銀出力は1社ずつです。他社のチェックを外してください。" }
  const drafts = rows.some((row) => row.status === "draft")
  const paid = rows.some((row) => row.status === "paid")
  if (drafts || paid) {
    const names = [drafts && "要確認", paid && "支払い済み"].filter(Boolean).join("・")
    return { problem: `${names}の請求書があるため、全銀出力できません。` }
  }
  const client = clients.find(({ id }) => id === rows[0]?.client_id)
  if (!client) return { problem: "請求先の設定を確認できません。一覧を更新してください。" }
  if (!client.sender) {
    return { problem: `${client.name}の依頼人が未設定です。`, unset: client }
  }
  return { payer: { ...client, sender: client.sender } }
}
