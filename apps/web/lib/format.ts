import type { Account, Match } from "@invoice/schemas"

export { STATUS_LABELS } from "@invoice/core/list"

const ACCOUNT_TYPES: Record<string, string> = {
  "1": "普通",
  "2": "当座",
  "4": "貯蓄",
  "9": "その他",
}

const DECIMALS: Intl.NumberFormatOptions = { maximumFractionDigits: 12 }

export function number(value: number): string {
  return value.toLocaleString("ja-JP", DECIMALS)
}

export function yen(value: number | null | undefined, blank = "金額未入力"): string {
  if (value == null) return blank
  return `${value < 0 ? "−" : ""}¥${number(Math.abs(value))}`
}

export function day(value: string | null | undefined, blank = "未入力"): string {
  return value ? value.replaceAll("-", "/") : blank
}

/** 空欄と不正な値を区別する。月日を入れ替えたり、月末を翌月に繰り上げたりしない。 */
export function parseDay(text: string): string | null {
  const value = text.normalize("NFKC").trim()
  if (!value) return ""
  const parts =
    /^(\d{4})(\d{2})(\d{2})$/.exec(value) ?? /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value)
  if (!parts || parts[1] === "0000") return null
  const [, year, month, date] = parts
  const iso = [year, month!.padStart(2, "0"), date!.padStart(2, "0")].join("-")
  const time = new Date(iso + "T00:00:00Z")
  return Number.isFinite(time.getTime()) && time.toISOString().startsWith(iso) ? iso : null
}

export function isMatched(status: Match["status"]): boolean {
  return status === "matched" || status === "normalized"
}

export function accountText(account: Account): string {
  const type = ACCOUNT_TYPES[account.account_type] ?? account.account_type
  return [account.bank_code, account.branch_code, type, account.account_number].join("　")
}

/** 選択肢の値を画面の言葉にする。 */
export function choiceLabel(name: string, value: unknown): string {
  if (name === "account_type") return ACCOUNT_TYPES[String(value)] ?? String(value)
  if (name === "tax_included") return value ? "税込" : "税抜"
  if (typeof value === "boolean") return value ? "はい" : "いいえ"
  return String(value)
}

/** 比較表と閲覧専用の欄に出す値。空欄と0は区別する。 */
export function displayValue(name: string, value: unknown, blank = "—"): string {
  if (value == null || value === "") return blank
  if (name === "account_type" || typeof value === "boolean") return choiceLabel(name, value)
  if (typeof value === "number") {
    return number(value) + (name === "rate" || name === "tax_rate" ? "%" : "")
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value)
}

/**
 * 入力した数値を読み取る。全角数字と桁区切りを受け付ける。
 * 空欄は null、数値として扱えない入力は NaN を返す。
 */
export function parseNumber(text: string, integer: boolean): number | null {
  const normalized = text.normalize("NFKC").replace(/[,\s¥]/g, "")
  if (!normalized) return null
  const pattern = integer ? /^[+-]?\d+$/ : /^[+-]?\d+(\.\d+)?$/
  return pattern.test(normalized.replace("−", "-")) ? Number(normalized.replace("−", "-")) : NaN
}
