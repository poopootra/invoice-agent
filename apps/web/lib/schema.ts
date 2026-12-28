import type { Data, Invoice, Spec } from "@invoice/schemas"

export const BANK_FIELDS = [
  "bank_name",
  "bank_code",
  "branch_name",
  "branch_code",
  "account_type",
  "account_number",
  "account_holder_kana",
  "fee_bearer",
]
export const SUMMARY_FIELDS = [
  "issuer",
  "recipient",
  "invoice_number",
  "issued_on",
  "due_on",
  "due_text",
]
export const AMOUNT_FIELDS = ["subtotal", "tax", "total"]
export const TABLE_FIELDS = ["items", "tax_breakdown"]

/** 基本情報のタブで直す項目。 */
export function inSummary(name: string): boolean {
  return SUMMARY_FIELDS.includes(name) || AMOUNT_FIELDS.includes(name)
}

const KNOWN = new Set([
  ...BANK_FIELDS,
  ...SUMMARY_FIELDS,
  ...AMOUNT_FIELDS,
  ...TABLE_FIELDS,
  "notes",
])

/** 独自スキーマで追加された項目。 */
export function extraFields(schema: Invoice["schema"]): string[] {
  return Object.keys(schema.properties).filter((name) => !KNOWN.has(name))
}

type FieldKind = "choice" | "json" | "date" | "integer" | "number" | "text"

function typeOf(spec: Spec): string | undefined {
  return Array.isArray(spec.type) ? spec.type.find((type) => type !== "null") : spec.type
}

export function fieldKind(name: string, spec: Spec): FieldKind {
  const type = typeOf(spec)
  if (spec.enum || type === "boolean") return "choice"
  if (type === "array" || type === "object") return "json"
  if (type === "integer" || type === "number") return type
  return name === "issued_on" || name === "due_on" ? "date" : "text"
}

export function choicesOf(spec: Spec): unknown[] {
  return (spec.enum ?? [true, false]).filter((value) => value !== null)
}

export function titleOf(name: string, spec: Spec | undefined): string {
  return spec?.title || name
}

export type Row = Record<string, unknown>

/**
 * 表で編集できる明細だけを返す。スキーマに型のない列や想定外の値が含まれる場合は、
 * 値を落とさないようにJSONのまま編集する。
 */
export function tableRows(
  value: unknown,
  spec: Spec
): { rows: Row[]; fields: [string, Spec][] } | null {
  const fields = Object.entries(spec.items?.properties ?? {})
  if (!Array.isArray(value) || !fields.length) return null
  if (!fields.every(([, field]) => field.type || field.enum)) return null
  const names = new Set(fields.map(([name]) => name))
  const plain = value.every(
    (row) =>
      row !== null &&
      typeof row === "object" &&
      !Array.isArray(row) &&
      Object.keys(row).every((name) => names.has(name))
  )
  return plain ? { rows: value as Row[], fields } : null
}

export function lineCount(data: Data): number {
  return Array.isArray(data.items) ? data.items.length : 0
}

export function amountOf(data: Data, name: string): number | null {
  const value = data[name]
  return typeof value === "number" ? value : null
}

export function textOf(data: Data, name: string): string | null {
  const value = data[name]
  return typeof value === "string" && value.trim() ? value : null
}
