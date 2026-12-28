/** 支払う会社（請求先）の登録内容の検査と、宛名を照合するための表記の統一。 */
import { clients, ne, type Db } from "@invoice/db"
import { isPrintable, ValidationError, type Sender } from "@invoice/schemas"
import { nameKey } from "@invoice/schemas/customers"
import { senderSchema } from "@invoice/schemas/server"
import { senderIssues } from "@invoice/zengin"

const DEMO_BANK = "0000"
const HONORIFIC = / ?(?:御 ?中|様)$/
const NAME_LENGTH = 200
const ALIAS_COUNT = 100

// Python の str.split() と strip() が除く文字。JavaScript の \s とは制御文字とBOMの扱いが違う。
const SPACE = "\\t-\\r\\x1c- \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000"
const WORDS = new RegExp(`[^${SPACE}]+`, "g")
const STRIPPED = new RegExp(`[^${SPACE}](?:.*[^${SPACE}])?`, "s")

function words(value: unknown): string[] {
  return typeof value === "string" ? (value.match(WORDS) ?? []) : []
}

/** 改行を含む空白をすべて除いた文字列。文字列でなければ空。 */
export function compact(value: unknown): string {
  return words(value).join("")
}

/** 敬称を除いた宛名。 */
export function companyName(value: unknown): string {
  return words(value).join(" ").replace(HONORIFIC, "")
}

/** 字幅、空白、敬称、法人格の略記の差だけを除く。前株と後株は区別する。 */
export function companyKey(value: unknown): string {
  // 文字の間を空けた半角カナは濁点も離れているため、字幅をそろえる前に詰める。
  return nameKey(compact(companyName(value)))
}

function checkName(value: unknown, title: string): string {
  const text = typeof value === "string" ? (STRIPPED.exec(value)?.[0] ?? "") : ""
  if (!companyKey(text) || [...text].length > NAME_LENGTH || !isPrintable(text)) {
    throw new ValidationError(`${title}は${NAME_LENGTH}文字までの1行で入力してください。`)
  }
  return text
}

/** 全銀ファイルに記録できる依頼人だけを通す。試験銀行は検証用台帳に限定する。 */
export function checkSender(value: unknown, demo: boolean): Sender {
  const { data: sender } = senderSchema.safeParse(value)
  if (!sender) throw new ValidationError("依頼人の項目を確認してください。")
  if (demo && sender.bank_code !== DEMO_BANK) {
    throw new ValidationError(`検証用台帳の依頼人には、銀行コード${DEMO_BANK}を指定してください。`)
  }
  if (!demo && sender.bank_code === DEMO_BANK) {
    throw new ValidationError(`銀行コード${DEMO_BANK}は検証用台帳だけで使用できます。`)
  }
  const issues = senderIssues(sender)
  if (issues.length) throw new ValidationError(issues.join(" "))
  return sender
}

/** 画面やAPIから届いた請求先の登録内容。 */
export interface ClientInput {
  name: unknown
  aliases: unknown
  /** 後から登録できる。未設定の間は全銀出力できない。 */
  sender: unknown
}

/** 登録する会社名、別名、依頼人を返す。 */
export function checkClient(input: ClientInput, demo: boolean) {
  const name = checkName(input.name, "会社名")
  if (!Array.isArray(input.aliases) || input.aliases.length > ALIAS_COUNT) {
    throw new ValidationError(`別名は${ALIAS_COUNT}件までの一覧で指定してください。`)
  }
  const aliases = [...new Set(input.aliases.map((alias: unknown) => checkName(alias, "別名")))]
  const sender = input.sender === null ? null : checkSender(input.sender, demo)
  return { name, aliases, sender }
}

/** 会社名は必ず1社を指すようにする。別名どうしの重複は、宛名を未分類にして人に委ねる。 */
export function checkOverlap(db: Db, id: number | null, name: string, aliases: string[]): void {
  const own = companyKey(name)
  const names = new Set([own, ...aliases.map(companyKey)])
  const others = db
    .select({ name: clients.name, aliases: clients.aliases })
    .from(clients)
    .where(id === null ? undefined : ne(clients.id, id))
    .orderBy(clients.id)
    .all()
  const other = others.find(
    (row) =>
      names.has(companyKey(row.name)) || row.aliases.some((alias) => companyKey(alias) === own)
  )
  if (other) {
    throw new ValidationError(
      `「${other.name}」の会社名または別名と重なっています。` +
        "会社名は、ほかの会社に使っていない表記で登録してください。"
    )
  }
}

/** 会社名と別名の表記から引いた、請求先の番号と登録名。 */
export type ClientIndex = Map<string, Map<number, string>>

/** 会社名と別名の表記から請求先を引く。同じ別名を持つ会社はすべて残す。 */
export function clientIndex(db: Db): ClientIndex {
  const index: ClientIndex = new Map()
  const rows = db
    .select({ id: clients.id, name: clients.name, aliases: clients.aliases })
    .from(clients)
    .orderBy(clients.id)
    .all()
  for (const { id, name, aliases } of rows) {
    for (const key of [name, ...aliases].map(companyKey)) {
      index.set(key, (index.get(key) ?? new Map<number, string>()).set(id, name))
    }
  }
  return index
}
