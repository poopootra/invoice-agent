/** プロジェクト設定。ログイン情報の管理は各社の公式クライアントに任せる。 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { ValidationError, type Sender } from "@invoice/schemas"

/** AI_PROVIDER に指定できる値と、送信先として画面に示す名前。 */
export const PROVIDERS = {
  chatgpt: "ChatGPT / Codex",
  claude: "Claude",
  antigravity: "Antigravity",
} as const
export type Provider = keyof typeof PROVIDERS

export const SENDER_FIELDS = [
  "client_code",
  "name_kana",
  "bank_code",
  "branch_code",
  "account_type",
  "account_number",
] as const satisfies readonly (keyof Sender)[]

const DEMO_SENDER: Sender = {
  client_code: "0000000000",
  name_kana: "ﾃｽﾄ ｿｳｷﾝﾌｶ",
  bank_code: "0000",
  branch_code: "000",
  account_type: "1",
  account_number: "0000000",
}

const DEFAULT_SCHEMA = ".agents/skills/invoice-structure/references/invoice.schema.json"
const AI_PACKAGE = "packages/ai/package.json"

type SettingsValues = Omit<Settings, "provider_label" | "using" | "with">

/** 起動時に決まる設定。値を変えるときは with で新しい設定を作る。 */
export class Settings {
  readonly database: string
  readonly schema_file: string
  readonly provider: Provider
  readonly model: string
  readonly antigravity_mode: "cli" | "sdk"
  readonly project: string
  readonly location: string
  /** 請求先ごとに分かれる前の台帳を移行するときだけ使う依頼人。 */
  readonly sender: Sender
  readonly newline: "none" | "crlf"
  readonly demo: boolean
  /** .env と台帳の相対パスの基準になるフォルダ。 */
  readonly root: string

  constructor(values: SettingsValues) {
    this.database = values.database
    this.schema_file = values.schema_file
    this.provider = values.provider
    this.model = values.model
    this.antigravity_mode = values.antigravity_mode
    this.project = values.project
    this.location = values.location
    this.sender = values.sender
    this.newline = values.newline
    this.demo = values.demo
    this.root = values.root
  }

  /** 画面と比較結果に示す送信先。 */
  get provider_label(): string {
    let label: string = PROVIDERS[this.provider]
    if (this.provider === "antigravity") {
      // sdk は Antigravity ではなく、Google Cloud の Vertex AI に直接送る。
      label = this.antigravity_mode === "sdk" ? "Google Vertex AI" : `${label} / CLI`
    }
    return this.model ? `${label} · ${this.model}` : label
  }

  with(changes: Partial<SettingsValues>): Settings {
    return new Settings({ ...this, ...changes })
  }

  /** 送信先を切り替える。AI_MODEL は AI_PROVIDER に指定した送信先だけに適用する。 */
  using(provider: string): Settings {
    if (!isProvider(provider)) throw unknownProvider()
    return provider === this.provider ? this : this.with({ provider, model: "" })
  }
}

function isProvider(value: string): value is Provider {
  return Object.hasOwn(PROVIDERS, value)
}

function unknownProvider(): ValidationError {
  const names = Object.keys(PROVIDERS).join(" / ")
  return new ValidationError(`AI_PROVIDER は ${names} のいずれかです。`)
}

export interface SettingsOptions {
  /** 検証専用の台帳と架空の依頼人を使う。 */
  demo?: boolean
  /** 設定の代わりに使う通常台帳。相対パスは作業中のフォルダから解決する。 */
  db?: string
  /** .env のあるフォルダ。省略すると INVOICE_AGENT_ROOT、なければアプリのフォルダを使う。 */
  root?: string
}

export function loadSettings({ demo = false, db, root }: SettingsOptions = {}): Settings {
  if (demo && db !== undefined) {
    throw new ValidationError("検証用台帳を使うときは、別のデータベースを指定できません。")
  }
  const base = resolved(resolve(root ?? (process.env.INVOICE_AGENT_ROOT || applicationRoot())))
  const file = readEnvFile(join(base, ".env"))
  const get = (name: string, fallback = "") =>
    ((process.env[name] ?? file.get(name)) || fallback).trim()
  const locate = (name: string, value: string) => {
    if (/^~[^/]/.test(value)) {
      throw new ValidationError(`${name} の ~ の後にユーザー名は指定できません。`)
    }
    return resolved(
      resolve(
        base,
        value.replace(/^~/, () => homedir())
      )
    )
  }

  const provider = get("AI_PROVIDER", "chatgpt").toLowerCase()
  if (!isProvider(provider)) throw unknownProvider()
  const mode = get("ANTIGRAVITY_MODE", "cli").toLowerCase()
  if (mode !== "cli" && mode !== "sdk") {
    throw new ValidationError("ANTIGRAVITY_MODE は cli または sdk を指定してください。")
  }
  const newline = get("ZENGIN_NEWLINE", "none").toLowerCase()
  if (newline !== "none" && newline !== "crlf") {
    throw new ValidationError("ZENGIN_NEWLINE は none または crlf を指定してください。")
  }
  const common = {
    provider,
    model: get("AI_MODEL"),
    antigravity_mode: mode,
    project: get("GOOGLE_CLOUD_PROJECT"),
    location: get("GOOGLE_CLOUD_LOCATION", "global"),
    demo,
    root: base,
  } as const
  const defaultSchema = join(applicationRoot(), DEFAULT_SCHEMA)
  if (demo) {
    // 検証用の台帳と依頼人を本番設定から切り離す。場所を変えられるのはテストだけで、.env は見ない。
    const database = process.env.INVOICE_DEMO_DB || ".local/demo/invoices.sqlite3"
    return new Settings({
      ...common,
      database: locate("INVOICE_DEMO_DB", database),
      schema_file: defaultSchema,
      sender: DEMO_SENDER,
      newline: "none",
    })
  }
  return new Settings({
    ...common,
    database:
      db === undefined
        ? locate("INVOICE_DB", get("INVOICE_DB", ".local/invoices.sqlite3"))
        : resolved(resolve(db)),
    schema_file: locate("INVOICE_SCHEMA", get("INVOICE_SCHEMA", defaultSchema)),
    sender: {
      client_code: get("ZENGIN_CLIENT_CODE"),
      name_kana: get("ZENGIN_NAME_KANA"),
      bank_code: get("ZENGIN_BANK_CODE"),
      branch_code: get("ZENGIN_BRANCH_CODE"),
      account_type: get("ZENGIN_ACCOUNT_TYPE"),
      account_number: get("ZENGIN_ACCOUNT_NUMBER"),
    },
    newline,
  })
}

/**
 * 付属のスキルとAIの処理があるフォルダ。
 * ビルドした画面ではコードの位置から分からないため、起動時の指定と作業中のフォルダも探す。
 */
export function applicationRoot(): string {
  const starts: (string | undefined)[] = [
    import.meta.dirname,
    process.env.INVOICE_AGENT_ROOT,
    process.cwd(),
  ]
  for (const start of starts) {
    if (!start) continue
    for (let folder = resolve(start); ; folder = dirname(folder)) {
      if ([DEFAULT_SCHEMA, AI_PACKAGE].every((name) => existsSync(join(folder, name))))
        return folder
      if (folder === dirname(folder)) break
    }
  }
  throw new ValidationError(
    "アプリのフォルダが見つかりません。INVOICE_AGENT_ROOT に絶対パスを指定してください。"
  )
}

/** 存在するところまでシンボリックリンクを解決する。 */
function resolved(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(resolved(parent), basename(path))
  }
}

function readEnvFile(path: string): Map<string, string> {
  const info = statSync(path, { throwIfNoEntry: false })
  if (!info?.isFile() && !info?.isFIFO()) return new Map()
  let text
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path))
  } catch {
    throw new ValidationError(
      "設定ファイル（.env）を読み込めません。権限と文字コード（UTF-8）を確認してください。"
    )
  }
  return parseEnv(text)
}

const ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
}

/**
 * 以前の設定をそのまま使えるよう、python-dotenv と同じ規則で読む。変数は展開しない。
 * Node.js の parseEnv は値の途中の # 以降を捨てるため、台帳のパスが別の場所を指すことがある。
 */
export function parseEnv(source: string): Map<string, string> {
  const text = source.replace(/\r\n?/g, "\n")
  const values = new Map<string, string>()
  let position = 0
  const read = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = position
    const match = pattern.exec(text)
    if (match) position = pattern.lastIndex
    return match
  }
  const readValue = (): string | undefined => {
    const quoted = read(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/sy)
    if (quoted) {
      const [, single, double = ""] = quoted
      return single === undefined
        ? double.replace(/\\([\\'"abfnrtv])/g, (_, char: string) => ESCAPES[char] ?? char)
        : single.replace(/\\([\\'])/g, "$1")
    }
    // 空白の後の # からを注釈とみなす。
    const plain = read(/(?!['"])[^\n]*/y)
    return plain?.[0].replace(/(?<!\s)\s+#[^\n]*/, "").trimEnd()
  }

  while (position < text.length) {
    read(/\s*(?:export[^\S\n]+)?/y)
    const [, quotedKey, key = quotedKey] = read(/'([^']+)'|((?!')[^=#\s]+)/y) ?? []
    read(/[^\S\n]*/y)
    const equal = key === undefined ? null : read(/=([^\S\n]*)/y)
    const value = !equal || (equal[1] && text[position] === "#") ? "" : readValue()
    // 書き方の誤りがある行は、残りを読み飛ばす。
    if (value !== undefined && read(/(?:[^\S\n]*#[^\n]*)?[^\S\n]*(?:\n|$)/y)) {
      if (key !== undefined) values.set(key, value)
    } else {
      read(/[^\n]*\n?/y)
    }
  }
  return values
}
