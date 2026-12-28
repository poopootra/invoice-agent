/** 全銀協の総合振込（Shift_JIS、120バイト固定長）の試作プロファイル。 */

import { ValidationError } from "./errors"

const RECORD_WIDTH = 120
const MAX_AMOUNT = 9_999_999_999
const MAX_TOTAL = 999_999_999_999
const MAX_COUNT = 999_999

// 全銀協「適用業務およびレコード・フォーマット」付録1 注1。
// 総合振込の名義では半角の「ヲ」を許し、小書きカナは対象外。
const NAME_CHARS = /^[A-Z0-9 ｦｱ-ﾝﾞﾟ().-]+$/

type Fields = Readonly<Record<string, unknown>>

interface Account {
  bank_code: string
  branch_code: string
  account_type: string
  account_number: string
}
type AccountField = keyof Account

export type TransferField = AccountField | "account_holder_kana" | "amount"

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isDigits(value: unknown, minimum: number, maximum = minimum): value is string {
  return (
    typeof value === "string" &&
    value.length >= minimum &&
    value.length <= maximum &&
    /^[0-9]+$/.test(value)
  )
}

/** 月日の入れ替えや月末の繰り上げをせず、YYYY-MM-DD形式の実在する日付だけを認める。 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false
  const time = new Date(`${value}T00:00:00Z`)
  return (
    !value.startsWith("0000") &&
    Number.isFinite(time.getTime()) &&
    time.toISOString().startsWith(value)
  )
}

function accountProblems(
  account: Fields,
  label: string,
  allowedTypes: readonly string[]
): Partial<Record<AccountField, string>> {
  const issues: Partial<Record<AccountField, string>> = {}
  if (!isDigits(account.bank_code, 4)) {
    issues.bank_code = `${label}の銀行コードは半角数字4桁で入力してください。`
  }
  if (!isDigits(account.branch_code, 3)) {
    issues.branch_code = `${label}の支店コードは半角数字3桁で入力してください。`
  }
  if (!allowedTypes.some((type) => type === account.account_type)) {
    issues.account_type = `${label}の預金種目は ${allowedTypes.join("、")} から選んでください。`
  }
  if (!isDigits(account.account_number, 1, 7)) {
    issues.account_number = `${label}の口座番号は半角数字1〜7桁で入力してください。`
  }
  return issues
}

function nameIssue(value: unknown, label: string, width: number): string | null {
  if (typeof value !== "string" || !value.trim()) return `${label}を入力してください。`
  if (value.startsWith(" ") || !NAME_CHARS.test(value)) {
    return `${label}は左詰めで、全銀で使用できる半角カナ・英大文字・数字・記号を使ってください。`
  }
  // 使用できる文字は、濁点と半濁点も含めてすべて1字が1バイトになる。
  if (value.length > width) return `${label}はShift_JISで${width}バイト以内で入力してください。`
  return null
}

/** 振込明細で修正が必要な項目名と内容を返す。 */
export function transferProblems(transfer: Fields): Partial<Record<TransferField, string>> {
  const issues: Partial<Record<TransferField, string>> = accountProblems(transfer, "振込先", [
    "1",
    "2",
    "4",
    "9",
  ])
  const issue = nameIssue(transfer.account_holder_kana, "受取人名義", 30)
  if (issue) issues.account_holder_kana = issue
  const { amount } = transfer
  if (
    typeof amount !== "number" ||
    !Number.isInteger(amount) ||
    amount < 1 ||
    amount > MAX_AMOUNT
  ) {
    issues.amount = "振込金額は1〜9,999,999,999円の整数で入力してください。"
  }
  return issues
}

/** 振込明細で確認が必要な内容を返す。有効なら空の配列を返す。 */
export function transferIssues(transfer: unknown): string[] {
  if (!isFields(transfer)) return ["振込明細は項目名と値の組み合わせで指定してください。"]
  return Object.values(transferProblems(transfer))
}

export function senderIssues(sender: unknown): string[] {
  if (!isFields(sender)) return ["振込依頼人は項目名と値の組み合わせで指定してください。"]
  const issues = Object.values(accountProblems(sender, "出金口座", ["1", "2", "9"]))
  if (!isDigits(sender.client_code, 10)) {
    issues.push("振込依頼人コードは半角数字10桁で入力してください。")
  }
  const issue = nameIssue(sender.name_kana, "振込依頼人名義", 40)
  if (issue) issues.push(issue)
  return issues
}

/**
 * Shift_JISの1バイトを1字で表す文字列にする。
 * 半角カナの U+FF61〜U+FF9F は、Shift_JISでは 0xA1〜0xDF に同じ順で並ぶ。
 */
function shiftJis(name: string): string {
  return name.replace(/[｡-ﾟ]/g, (kana) => String.fromCharCode(kana.charCodeAt(0) - 0xfec0))
}

function bankFields({ bank_code, branch_code }: Account): string {
  // 銀行名と支店名は全銀協仕様の任意項目。試作ではコードを使用する。
  return bank_code + " ".repeat(15) + branch_code + " ".repeat(15)
}

function accountFields({ account_type, account_number }: Account): string {
  return account_type + account_number.padStart(7, "0")
}

/**
 * 入力を検査し、全銀の試作プロファイルで1つのファイルの内容にする。
 *
 * CRLF指定時は最終レコードもCRLFで終える。文字コードはShift_JIS。
 * レイアウトは全銀協「適用業務およびレコード・フォーマット」の8章を参照。
 * https://www.zenginkyo.or.jp/fileadmin/res/abstract/efforts/system/jba_protocol_pc.pdf#page=38
 */
export function buildZengin(
  sender: unknown,
  transfers: readonly unknown[],
  transferDate: unknown,
  newline: string = "none"
): Buffer {
  if (newline !== "none" && newline !== "crlf") {
    throw new ValidationError("改行形式は none（なし）か crlf を指定してください。")
  }
  if (!transfers.length) throw new ValidationError("振込明細を1件以上指定してください。")
  if (transfers.length > MAX_COUNT) {
    throw new ValidationError("振込件数は999,999件以内で指定してください。")
  }
  if (!isCalendarDate(transferDate)) {
    throw new ValidationError("振込日は実在する日付をYYYY-MM-DD形式で入力してください。")
  }
  const senderProblems = senderIssues(sender)
  if (senderProblems.length) throw new ValidationError(senderProblems.join(" "))

  const payer = sender as Account & { client_code: string; name_kana: string }
  const records = [
    "1210" + // ヘッダー、総合振込、JIS区分。
      payer.client_code +
      shiftJis(payer.name_kana).padEnd(40) +
      transferDate.slice(5).replace("-", "") +
      bankFields(payer) +
      accountFields(payer) +
      " ".repeat(17),
  ]
  let total = 0
  for (const [index, transfer] of transfers.entries()) {
    const problems = transferIssues(transfer)
    if (problems.length) {
      throw new ValidationError(`振込明細${index + 1}件目。${problems.join(" ")}`)
    }
    const payee = transfer as Account & { account_holder_kana: string; amount: number }
    total += payee.amount
    if (total > MAX_TOTAL) {
      throw new ValidationError("振込金額の合計は999,999,999,999円以内で指定してください。")
    }
    // 未使用の手形交換所は0000、新規コードは0、振込指定は7（電信）。
    // 固定値は群馬銀行の例を参照。顧客コードは全銀協の数値欄なので
    // 0埋めし、未使用のEDI識別欄は空白にする。銀行ごとに取込仕様が異なる。
    // https://www.gunmabank.co.jp/hojin/biznb/service/pdf/z_format1.pdf
    records.push(
      "2" +
        bankFields(payee) +
        "0000" +
        accountFields(payee) +
        shiftJis(payee.account_holder_kana).padEnd(30) +
        String(payee.amount).padStart(10, "0") +
        "0" +
        "0".repeat(20) +
        "7" +
        " ".repeat(8)
    )
  }
  records.push(
    "8" +
      String(transfers.length).padStart(6, "0") +
      String(total).padStart(12, "0") +
      " ".repeat(101)
  )
  records.push("9" + " ".repeat(119))
  if (records.some((record) => record.length !== RECORD_WIDTH)) {
    throw new ValidationError("全銀レコードを120バイトに整形できませんでした。")
  }
  const end = newline === "crlf" ? "\r\n" : ""
  return Buffer.from(records.join(end) + end, "latin1")
}
