/** マスター更新と承認の両方で、同じ照合条件を適用する。 */
import { isDeepStrictEqual } from "node:util"
import { and, clients, count, customers, eq, inArray, invoices, isNull, or, sql } from "@invoice/db"
import type { Db } from "@invoice/db"
import { LookupError, ValidationError } from "@invoice/schemas"
import type { Customer, CustomerPreview, Data, Match, Review } from "@invoice/schemas"
import { matchCustomer, normalizeAccountNumber, parseCustomers } from "@invoice/schemas/customers"
import { reconciliationNote, reviewIssues, summarize } from "@invoice/schemas/server"
import { clientIndex, companyKey, type ClientIndex } from "./clients"

/** 宛名から決まった請求先と、その会社のマスターとの照合結果。 */
export type Found = Pick<Review, "client_id" | "client_name" | "match">

/** 照合できた口座は、請求書の記載ではなくマスターの登録値を全銀ファイルに使う。 */
const BANK_FIELDS = [
  "bank_code",
  "branch_code",
  "account_type",
  "account_number",
  "account_holder_kana",
] as const

export const CUSTOMER_COLUMNS = {
  customer_id: customers.customer_id,
  customer_name: customers.customer_name,
  bank_code: customers.bank_code,
  branch_code: customers.branch_code,
  account_type: customers.account_type,
  account_number: customers.account_number,
  account_holder_kana: customers.account_holder_kana,
}

/** 保存する請求書に必ず付ける、版と更新日時。 */
export const NEXT_REVISION = {
  revision: sql`${invoices.revision} + 1`,
  updated_at: sql`CURRENT_TIMESTAMP`,
}

function isMatched({ status }: Match): boolean {
  return status === "matched" || status === "normalized"
}

/** 宛名で1社に決まった請求先と、その会社のマスターだけを使った照合結果を返す。 */
export function lookup(db: Db, data: Data, index: ClientIndex = clientIndex(db)): Found {
  const key = companyKey(data.recipient)
  const found = key ? [...(index.get(key) ?? [])] : []
  const [client] = found
  if (client && found.length === 1) {
    const [client_id, client_name] = client
    const number = normalizeAccountNumber(data.account_number)
    const candidates =
      number === null
        ? []
        : db
            .select(CUSTOMER_COLUMNS)
            .from(customers)
            .where(and(eq(customers.client_id, client_id), eq(customers.account_number, number)))
            .all()
    return { client_id, client_name, match: matchCustomer(data, candidates) }
  }
  const names = found.map(([, name]) => name)
  return { client_id: null, client_name: null, match: unresolved(key, names) }
}

/** 請求先が1社に決まらない理由。names は宛名と一致した会社の登録名。 */
function unresolved(key: string, names: string[]): Match {
  const customer = null
  if (!key) {
    const message = "請求先が空欄です。支払う会社の登録名を入力してください。"
    return { status: "missing", message, customer }
  }
  if (!names.length) {
    const message =
      "請求先が未登録です。登録した会社名に直すか、設定で会社名または別名を登録してください。"
    return { status: "unknown", message, customer }
  }
  const message =
    `請求先が複数の会社（${names.join("、")}）に一致します。` +
    "支払う会社の登録名に直してください。"
  return { status: "ambiguous", message, customer }
}

/** 元の読取値を残し、照合が成功した登録口座だけを全銀用に使う。 */
export function paymentData(data: Data, match: Match): Data {
  const { customer } = match
  if (!customer || !isMatched(match)) return data
  return { ...data, ...Object.fromEntries(BANK_FIELDS.map((field) => [field, customer[field]])) }
}

/** found は lookup の結果か、保存済みの請求書。請求先と照合結果を同じ項目名で持つ。 */
export function review(data: Data, amount: number | null, memo: string, found: Found): Review {
  const { client_id, client_name, match } = found
  const issues = [...reviewIssues(paymentData(data, match), amount, memo)]
  if (!isMatched(match)) {
    issues.unshift([client_id === null ? "recipient" : "account_number", match.message])
  } else if (client_id === null) {
    // 請求先を登録する前に出力した請求書。当時の照合結果は残っている。
    issues.unshift(["recipient", "請求先が未分類です。支払う会社を確認してください。"])
  }
  const { total } = data
  const comparable = amount !== null && typeof total === "number" && Number.isInteger(total)
  return {
    client_id,
    client_name,
    match,
    issues: issues.map(([, message]) => message),
    fields: [...new Set(issues.map(([field]) => field))],
    warning: reconciliationNote(data),
    totals: summarize(data),
    difference: comparable ? amount - total : null,
  }
}

interface Rematched {
  id: number
  client_id: number | null
  match: Match
}

/** 請求先か照合結果が変わった請求書を、確認前の状態に戻す。 */
function reset(db: Db, changes: Rematched[]): void {
  for (const { id, client_id, match } of changes) {
    db.update(invoices)
      .set({ client_id, match, status: "draft", ...NEXT_REVISION })
      .where(eq(invoices.id, id))
      .run()
  }
}

/** 請求先の登録変更を反映する。割り当て済みの出力済み・支払い済みは変えない。 */
export function reassign(db: Db): void {
  const index = clientIndex(db)
  const open = inArray(invoices.status, ["draft", "approved"])
  const rows = db
    .select({
      id: invoices.id,
      status: invoices.status,
      client_id: invoices.client_id,
      data: invoices.data,
      match: invoices.match,
    })
    .from(invoices)
    .where(or(open, isNull(invoices.client_id)))
    .all()
  const changes: Rematched[] = []
  for (const { id, status, client_id: assigned, data, match: saved } of rows) {
    const { client_id, match } = lookup(db, data, index)
    if (status === "draft" || status === "approved") {
      if (client_id !== assigned || !isDeepStrictEqual(match, saved)) {
        changes.push({ id, client_id, match })
      }
    } else if (client_id !== null) {
      // 未分類のまま出力・支払い済みになった請求書は会社だけを補い、当時の成功結果は残す。
      db.update(invoices)
        .set({ client_id, match: isMatched(saved) ? saved : match, ...NEXT_REVISION })
        .where(eq(invoices.id, id))
        .run()
    }
  }
  reset(db, changes)
}

/** 1社分の全件置換をプレビューし、版を指定されたときだけ呼出元のトランザクション内で反映。 */
export function applyCustomers(
  db: Db,
  content: Buffer,
  { demo, client_id, version }: { demo: boolean; client_id: number; version?: number }
): CustomerPreview {
  const client = db
    .select({ version: clients.master_version })
    .from(clients)
    .where(eq(clients.id, client_id))
    .get()
  if (!client) throw new LookupError("請求先が見つかりません。")
  const records = parseCustomers(content)
  if (!demo && records.some((record) => record.bank_code === "0000")) {
    throw new ValidationError("仮マスターは検証用台帳（--demo）に取り込んでください。")
  }
  if (demo && records.some((record) => record.bank_code !== "0000")) {
    throw new ValidationError("検証用台帳には試験銀行のマスターを指定してください。")
  }
  if (version !== undefined && version !== client.version) {
    throw new ValidationError("顧客マスターが更新されています。プレビューをやり直してください。")
  }
  const index = new Map<string, Customer[]>()
  for (const record of records) {
    const same = index.get(record.account_number)
    if (same) same.push(record)
    else index.set(record.account_number, [record])
  }

  const rows = db
    .select({
      id: invoices.id,
      status: invoices.status,
      data: invoices.data,
      match: invoices.match,
    })
    .from(invoices)
    .where(and(eq(invoices.client_id, client_id), inArray(invoices.status, ["draft", "approved"])))
    .all()
  const results = rows.map((row) => {
    const number = normalizeAccountNumber(row.data.account_number)
    const match = matchCustomer(row.data, (number !== null && index.get(number)) || [])
    return { ...row, client_id, match, changed: !isDeepStrictEqual(match, row.match) }
  })
  const changes = results.filter(({ changed }) => changed)
  const matched = results.filter(({ match }) => isMatched(match)).length
  const previous = db
    .select({ count: count() })
    .from(customers)
    .where(eq(customers.client_id, client_id))
    .get()
  if (version !== undefined) {
    replaceCustomers(db, client_id, records)
    reset(db, changes)
  }
  return {
    version: client.version,
    previous: previous?.count ?? 0,
    count: records.length,
    matched,
    alerts: results.length - matched,
    reset: changes.filter(({ status }) => status === "approved").length,
  }
}

function replaceCustomers(db: Db, client_id: number, records: Customer[]): void {
  db.delete(customers).where(eq(customers.client_id, client_id)).run()
  // 1つの文にまとめると、件数によってはSQLの変数の上限を超える。
  for (const record of records) {
    db.insert(customers)
      .values({ client_id, ...record })
      .run()
  }
  db.update(clients)
    .set({ master_version: sql`${clients.master_version} + 1` })
    .where(eq(clients.id, client_id))
    .run()
}
