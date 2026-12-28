/** 顧客マスターCSVの取り込みと振込先の照合。 */

import { transferIssues } from "@invoice/zengin"
import { CsvError, readCsv } from "./csv"
import { ValidationError } from "./errors"
import { halfwidthKana, isPrintable, normalizedWidth, strip } from "./text"
import type { Customer, Data, Match } from "./types"

const HEADERS = {
  customer_id: ["顧客ID", "顧客コード", "取引先ID", "取引先コード"],
  customer_name: ["顧客名", "顧客名称", "取引先名", "取引先名称", "登録名称"],
  bank_code: ["銀行コード", "金融機関コード"],
  branch_code: ["支店コード", "支店番号", "店舗コード", "店番"],
  account_type: ["預金種目", "口座種別", "預金種別", "科目"],
  account_number: ["口座番号"],
  account_holder_kana: ["口座名義カナ", "口座名義", "口座名義（カナ）", "振込先名義"],
} as const satisfies Record<keyof Customer, readonly string[]>
const FIELDS = Object.keys(HEADERS) as (keyof Customer)[]

const ACCOUNT_HEADERS = [
  ["bank_code", "銀行コード"],
  ["branch_code", "支店コード"],
  ["account_type", "預金種目"],
] as const

const ACCOUNT_TYPES = new Map([
  ["普通", "1"],
  ["普通預金", "1"],
  ["当座", "2"],
  ["当座預金", "2"],
  ["貯蓄", "4"],
  ["貯蓄預金", "4"],
  ["その他", "9"],
])

const SMALL_KANA = "ァィゥェォッャュョヮ"
const LARGE_KANA = "アイウエオツヤユヨワ"

// 法人種別や前株・後株の違いは照合でも保持する。
const COMPANY_FORMS = [
  ["株式会社", "株", "カブシキガイシャ", "カ"],
  ["有限会社", "有", "ユウゲンガイシャ", "ユ"],
  ["合同会社", "同", "ゴウドウガイシャ", "ド"],
  ["合名会社", "名", "ゴウメイガイシャ", "メ"],
  ["合資会社", "資", "ゴウシガイシャ", "シ"],
] as const

function textOf(value: unknown): string {
  return typeof value === "string" ? strip(value) : ""
}

/** 半角数字7桁の口座番号。1〜7桁の数字でなければ null を返す。 */
export function normalizeAccountNumber(value: unknown): string | null {
  const number = normalizedWidth(textOf(value))
  return /^[0-9]{1,7}$/.test(number) ? number.padStart(7, "0") : null
}

function accountType(value: unknown): string {
  const raw = normalizedWidth(textOf(value))
  return ACCOUNT_TYPES.get(raw) ?? raw
}

/** 字幅、半角の空白、法人格の略記の差を除いた名称。kana は口座名義のカナとして比べる。 */
export function nameKey(value: string, kana = false): string {
  let name = normalizedWidth(value.replaceAll("㈱", "(株)").replaceAll("㈲", "(有)"))
  name = name.replaceAll(" ", "")
  for (const [legal, short, fullKana, shortKana] of COMPANY_FORMS) {
    const [form, marker] = kana ? [fullKana, shortKana] : [legal, short]
    if (name.startsWith(`(${marker})`) || name.startsWith(`${marker})`)) {
      name = form + name.slice(name.indexOf(")") + 1)
      break
    }
    if (name.endsWith(`(${marker})`) || name.endsWith(`(${marker}`)) {
      name = name.slice(0, name.lastIndexOf("(")) + form
      break
    }
  }
  if (!kana) return name
  return Array.from(name, (char) => {
    const index = SMALL_KANA.indexOf(char)
    return index < 0 ? char : LARGE_KANA.charAt(index)
  })
    .join("")
    .toUpperCase()
}

function decoded(content: Uint8Array, encoding: "utf-8" | "shift_jis"): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(content)
  } catch {
    return null
  }
}

function decode(content: Uint8Array): string {
  // Node.js の shift_jis は、IBM・NECの拡張文字を含めてCP932と同じ文字になる。
  const text = decoded(content, "utf-8") ?? decoded(content, "shift_jis")
  if (text === null || text.includes("\0")) {
    throw new ValidationError("顧客マスターCSVはUTF-8またはCP932で保存してください。")
  }
  return text
}

function columnsOf(header: readonly string[]): Record<keyof Customer, number> {
  const names = header.map((cell) => strip(normalizedWidth(cell)).toLowerCase())
  const found = FIELDS.map((field) => {
    const accepted = [field, ...HEADERS[field].map((name) => normalizedWidth(name).toLowerCase())]
    const positions = [...names.keys()].filter((index) => accepted.includes(names[index] ?? ""))
    if (positions.length !== 1) {
      throw new ValidationError(
        `顧客マスターCSVの「${HEADERS[field][0]}」列を1つ指定してください。`
      )
    }
    return [field, positions[0]]
  })
  return Object.fromEntries(found) as Record<keyof Customer, number>
}

function customerOf(
  cells: readonly string[],
  columns: Record<keyof Customer, number>,
  line: number
): Customer {
  const raw = Object.fromEntries(
    FIELDS.map((field) => [field, strip(cells[columns[field]] ?? "")])
  ) as Record<keyof Customer, string>
  if (!Object.values(raw).every((value) => value && isPrintable(value))) {
    throw new ValidationError(`顧客マスターCSVの${line}行目に空欄または無効な文字があります。`)
  }
  const number = normalizeAccountNumber(raw.account_number)
  if (number === null) {
    throw new ValidationError(
      `顧客マスターCSVの${line}行目の口座番号は数字1〜7桁で入力してください。`
    )
  }
  const customer = {
    ...raw,
    bank_code: normalizedWidth(raw.bank_code),
    branch_code: normalizedWidth(raw.branch_code),
    account_type: accountType(raw.account_type),
    account_number: number,
    account_holder_kana: halfwidthKana(raw.account_holder_kana).toUpperCase(),
  }
  const issues = transferIssues({ ...customer, amount: 1 })
  if (issues.length) {
    throw new ValidationError(`顧客マスターCSVの${line}行目。${issues.join(" ")}`)
  }
  return customer
}

/** CSVを検証し、1振込口座につき1行を返す。入力はUTF-8またはCP932。 */
export function parseCustomers(content: Uint8Array): Customer[] {
  if (!content.length) throw new ValidationError("顧客マスターCSVを選択してください。")
  const customers: Customer[] = []
  const seen = new Set<string>()
  try {
    const rows = readCsv(decode(content))
    const header = rows.next().value?.cells ?? []
    const columns = columnsOf(header)
    for (const { line, cells } of rows) {
      if (!cells.some(strip)) continue
      if (cells.length !== header.length) {
        throw new ValidationError(`顧客マスターCSVの${line}行目の列数を確認してください。`)
      }
      const customer = customerOf(cells, columns, line)
      const identity = JSON.stringify([
        customer.customer_id,
        customer.bank_code,
        customer.branch_code,
        customer.account_type,
        customer.account_number,
      ])
      if (seen.has(identity)) {
        throw new ValidationError(
          `顧客マスターCSVの${line}行目は、同じ顧客・口座と重複しています。`
        )
      }
      seen.add(identity)
      customers.push(customer)
    }
  } catch (error) {
    if (!(error instanceof CsvError)) throw error
    throw new ValidationError(`顧客マスターCSVの${error.line}行目付近の形式を確認してください。`)
  }
  if (!customers.length) throw new ValidationError("顧客マスターCSVに振込先の行がありません。")
  return customers
}

function result(status: Match["status"], message: string, customer: Customer | null = null): Match {
  return { status, message, customer }
}

/** 口座情報と両方の名称を比較し、確認に使える照合状態を返す。 */
export function matchCustomer(data: Data, candidates: readonly Customer[]): Match {
  const number = normalizeAccountNumber(data.account_number)
  if (number === null) return result("missing", "照合には数字1〜7桁の口座番号が必要です。")

  const given = {
    bank_code: normalizedWidth(textOf(data.bank_code)),
    branch_code: normalizedWidth(textOf(data.branch_code)),
    account_type: accountType(data.account_type),
  }
  const blank = ACCOUNT_HEADERS.filter(([field]) => !given[field]).map(([, title]) => title)
  if (blank.length) {
    return result("missing", `照合に必要な${blank.join("・")}を確認してください。`)
  }
  const sameNumber = candidates.filter(
    (row) => normalizeAccountNumber(row.account_number) === number
  )
  if (!sameNumber.length) return result("unknown", "顧客マスターに同じ口座番号がありません。")

  const differing = (row: Customer) =>
    ACCOUNT_HEADERS.filter(([field]) => row[field] !== given[field]).map(([, title]) => title)
  const sameAccount = sameNumber.filter((row) => !differing(row).length)
  if (sameAccount.length > 1) {
    return result("ambiguous", "同じ振込口座が顧客マスターの複数行に登録されています。")
  }
  const [customer] = sameAccount
  if (!customer) {
    const [row, another] = sameNumber
    if (!row || another) {
      return result(
        "mismatch",
        "同じ口座番号はありますが、銀行・支店・預金種目の組み合わせが一致しません。"
      )
    }
    return result(
      "mismatch",
      `口座番号は同じですが、${differing(row).join("・")}が顧客マスターと一致しません。`,
      row
    )
  }

  const names = [
    {
      label: "請求元",
      found: textOf(data.issuer),
      registered: textOf(customer.customer_name),
      kana: false,
    },
    {
      label: "口座名義",
      found: textOf(data.account_holder_kana),
      registered: textOf(customer.account_holder_kana),
      kana: true,
    },
  ]
  const labelsOf = (rows: typeof names) => rows.map(({ label }) => label).join("・")
  const unknown = names.filter(({ found, registered }) => !found || !registered)
  if (unknown.length) {
    return result("missing", `照合に必要な${labelsOf(unknown)}を確認してください。`, customer)
  }
  const different = names.filter(
    ({ found, registered, kana }) => nameKey(found, kana) !== nameKey(registered, kana)
  )
  if (different.length) {
    return result("mismatch", `${labelsOf(different)}が顧客マスターと一致しません。`, customer)
  }
  if (names.some(({ found, registered }) => found !== registered)) {
    return result(
      "normalized",
      "名称の表記ゆれを確認しました。顧客マスターの登録名義を使用できます。",
      customer
    )
  }
  return result("matched", "振込口座と名称が顧客マスターに一致しました。", customer)
}
