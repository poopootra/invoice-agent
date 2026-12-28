/** 取り込みと修正で同じJSON Schemaを適用する。Node.js だけで使う。 */

import { readFileSync } from "node:fs"
import { isCalendarDate, transferProblems } from "@invoice/zengin"
import { add, decimal, multiply, reachesOne, toNumber } from "./decimal"
import { ValidationError } from "./errors"
import { checkData, compileSchema } from "./json-schema"
import { isObject } from "./resolve-schema"
import type { Data, Invoice, Review } from "./types"

export { senderSchema, statusSchema } from "./input"

/** 請求書ごとに保存するJSON Schema。ルートは type=object で、properties が1項目以上ある。 */
export type InvoiceSchema = Invoice["schema"] & { readonly required?: readonly string[] }

const AMOUNTS = ["subtotal", "tax", "total"]
const MAX_AMOUNT = 999_999_999_999
const MAX_BYTES = 128 * 1024

function isInteger(value: unknown): value is number {
  return Number.isInteger(value)
}

/** ほかのファイルやURLを参照していない。 */
function isSelfContained(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isSelfContained)
  if (!isObject(value)) return true
  return Object.entries(value).every(
    ([key, sub]) =>
      ((key !== "$ref" && key !== "$dynamicRef") ||
        (typeof sub === "string" && sub.startsWith("#"))) &&
      isSelfContained(sub)
  )
}

export function parseSchema(text: string): InvoiceSchema {
  let schema: unknown
  let selfContained: boolean
  try {
    schema = JSON.parse(text)
    selfContained = isSelfContained(schema)
  } catch {
    // 入れ子が深すぎて確かめられない場合も含む。
    throw new ValidationError("JSON Schemaを読み込めません。内容を確認してください。")
  }
  if (
    !isObject(schema) ||
    schema.type !== "object" ||
    !Object.keys(schema.properties ?? {}).length
  ) {
    throw new ValidationError("スキーマのルートには type=object と properties が必要です。")
  }
  if (!selfContained) {
    throw new ValidationError("スキーマの参照は同一ファイル内に限定してください。")
  }
  compileSchema(schema)
  return schema as InvoiceSchema
}

export function loadSchema(path: string): InvoiceSchema {
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
  } catch {
    throw new ValidationError(
      "指定したJSON Schemaを開けません。パスと文字コードを確認してください。"
    )
  }
  return parseSchema(text)
}

/** 別途抽出したJSONを読む。スキーマとの照合は登録時に行う。 */
export function parseData(text: string): Data {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new ValidationError("抽出結果のJSONを読み込めません。記述を確認してください。")
  }
  if (!isObject(data)) throw new ValidationError("抽出結果にはJSONオブジェクトが必要です。")
  return data
}

export function blankData(schema: InvoiceSchema): Data {
  const data = Object.fromEntries(
    (schema.required ?? []).map((key) => [
      key,
      schema.properties[key]?.type === "array" ? [] : null,
    ])
  )
  validate(data, schema)
  return data
}

/**
 * 保存するJSONのバイト数。以前と同じ上限になるよう、「,」と「:」の後に空白を1つ置いて数える。
 * JSONにすると別の値に変わるものがあれば、例外にする。
 */
function sizeOf(value: unknown): number {
  if (value === null || typeof value === "boolean") return String(value).length
  if (typeof value === "string" && value.isWellFormed()) {
    return Buffer.byteLength(JSON.stringify(value))
  }
  // 2の53乗以上の整数は、読み込んだ時点で元の数字と変わっているおそれがある。
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    (Number.isSafeInteger(value) || !Number.isInteger(value))
  ) {
    return String(value).length
  }
  const sizes = Array.isArray(value)
    ? value.map(sizeOf)
    : isObject(value)
      ? Object.entries(value).map(([key, item]) => sizeOf(key) + 2 + sizeOf(item))
      : null
  if (!sizes) throw new TypeError("JSONで保存できない値です。")
  return sizes.reduce((total, size) => total + size + 2, sizes.length ? 0 : 2)
}

function isStorable(data: unknown): boolean {
  try {
    return sizeOf(data) <= MAX_BYTES
  } catch {
    return false
  }
}

export function validate(data: unknown, schema: object): asserts data is Data {
  if (!isObject(data)) throw new ValidationError("抽出結果にはJSONオブジェクトが必要です。")
  checkData(data, schema)
  if (["issued_on", "due_on"].some((key) => data[key] != null && !isCalendarDate(data[key]))) {
    throw new ValidationError("発行日・支払期限は実在する日付をYYYY-MM-DD形式で入力してください。")
  }
  for (const key of AMOUNTS) {
    const value = data[key]
    if (value != null && !(isInteger(value) && Math.abs(value) <= MAX_AMOUNT)) {
      throw new ValidationError("金額は12桁以内の整数で入力してください。")
    }
  }
  if (!isStorable(data)) {
    throw new ValidationError("抽出結果のサイズまたは数値を確認してください。")
  }
}

/** 修正する項目名と、確認が必要な内容の組を返す。 */
export function reviewIssues(
  data: Data,
  amount: number | null,
  memo: string
): [field: string, message: string][] {
  const issues: [string, string][] = []
  if (typeof data.issuer !== "string" || !data.issuer.trim()) {
    issues.push(["issuer", "請求元を確認してください。"])
  }
  const total = data.total ?? null
  if (!isInteger(total) || total <= 0) {
    issues.push(["total", "税込請求額を確認してください。"])
  }
  issues.push(...Object.entries(transferProblems({ ...data, amount })))
  if (amount !== null && total !== null && amount !== total && !memo.trim()) {
    issues.push(["memo", "振込額と請求額が異なります。差額の理由をメモに入力してください。"])
  }
  return issues
}

/** 表の行。行でない値が混ざるときや、1行もないときは null を返す。 */
function rowsOf(value: unknown): Data[] | null {
  return Array.isArray(value) && value.length && value.every(isObject) ? value : null
}

/** 明細と税率別内訳の合計。金額のない行が残る間は集計しない。 */
export function summarize(data: Data): Review["totals"] {
  const column = (key: string, field: string): number | null => {
    const values = rowsOf(data[key])?.map((row) => row[field])
    if (!values?.every((value) => typeof value === "number")) return null
    return toNumber(values.map(decimal).reduce(add))
  }
  return {
    items: column("items", "amount"),
    base: column("tax_breakdown", "base"),
    tax: column("tax_breakdown", "tax"),
  }
}

/** 数量×単価と金額の差が1円以上ある行。1円未満は、明細側で端数を処理した可能性がある。 */
function isWrongProduct({ quantity, unit_price, amount }: Data): boolean {
  if (![quantity, unit_price, amount].every((value) => typeof value === "number")) return false
  const product = multiply(decimal(Number(quantity)), decimal(Number(unit_price)))
  return reachesOne(add(product, decimal(-Number(amount))))
}

/** 請求書の中の金額どうしの食い違い。源泉徴収や値引きのこともあるため、確認を止めずに知らせる。 */
export function reconciliationNote(data: Data): string | null {
  const notes: string[] = []
  const { subtotal = null, tax = null, total = null } = data
  if (isInteger(subtotal) && isInteger(tax) && isInteger(total) && tax + subtotal !== total) {
    notes.push("税抜金額と消費税の合計が請求額と異なります。源泉徴収や値引きを確認してください。")
  }

  const items = rowsOf(data.items)
  if (items) {
    const wrong = [...items.entries()].filter(([, row]) => isWrongProduct(row))
    if (wrong.length) {
      const lines = wrong.map(([index]) => index + 1).join("、")
      notes.push(`数量×単価と金額が異なる明細があります（${lines}行目）。`)
    }
    const amounts = items.map((row) => row.amount)
    if (amounts.every(isInteger)) {
      const sum = amounts.reduce((a, b) => a + b)
      const all = (included: boolean) => items.every((row) => row.tax_included === included)
      const stated = all(false) ? [subtotal] : all(true) ? [total] : [subtotal, total]
      if (!stated.includes(null) && !stated.includes(sum)) {
        notes.push("明細の合計と請求書の金額が異なります。税区分や調整額を確認してください。")
      }
    }
  }

  const taxes = rowsOf(data.tax_breakdown)
  for (const [field, stated, label] of [
    ["base", subtotal, "税率別の対象額"],
    ["tax", tax, "税率別の消費税"],
  ] as const) {
    const values = taxes?.map((row) => row[field])
    if (isInteger(stated) && values?.every(isInteger)) {
      if (values.reduce((a, b) => a + b) !== stated) {
        notes.push(`${label}の合計が請求書の記載と異なります。`)
      }
    }
  }
  return notes.join("\n") || null
}
