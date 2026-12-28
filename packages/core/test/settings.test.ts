/** 設定の優先順位と、検証用台帳の分離。実際の .env は読まない。 */
import assert from "node:assert/strict"
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import {
  applicationRoot,
  loadSettings,
  parseEnv,
  PROVIDERS,
  type SettingsOptions,
} from "../src/settings"
import { refused, temporaryFolder } from "./ledger-fixture"

const APP = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)))
const DEFAULT_SCHEMA = join(APP, ".agents/skills/invoice-structure/references/invoice.schema.json")

const { env } = process
const cwd = process.cwd()
beforeEach(() => {
  process.env = { PATH: env.PATH }
})
afterEach(() => {
  process.env = env
  process.chdir(cwd)
})

/** .env の内容だけを変えて読み込む。 */
function settingsIn(t: TestContext, content?: string | Buffer) {
  const root = temporaryFolder(t)
  if (content !== undefined) writeFileSync(join(root, ".env"), content)
  return { root, load: (options: SettingsOptions = {}) => loadSettings({ root, ...options }) }
}

test(".env がなければ、アプリの既定と指定したフォルダの台帳を使う", (t) => {
  const { root, load } = settingsIn(t)
  assert.deepEqual(
    { ...load() },
    {
      database: join(root, ".local/invoices.sqlite3"),
      schema_file: DEFAULT_SCHEMA,
      provider: "chatgpt",
      model: "",
      antigravity_mode: "cli",
      project: "",
      location: "global",
      sender: {
        client_code: "",
        name_kana: "",
        bank_code: "",
        branch_code: "",
        account_type: "",
        account_number: "",
      },
      newline: "none",
      demo: false,
      root,
    }
  )
})

test("環境変数、.env、既定の順に使い、空欄は既定に戻す", (t) => {
  const { root, load } = settingsIn(
    t,
    `
    AI_PROVIDER = " Claude "
    AI_MODEL=example
    INVOICE_DB=db/台帳#1.sqlite3 # 注釈
    INVOICE_SCHEMA=schema.json
    ZENGIN_NEWLINE=CRLF
    ZENGIN_NAME_KANA='ﾃｽﾄ ｿｳｷﾝﾌｶ'
    ZENGIN_ACCOUNT_NUMBER=0012345
    `
  )
  const settings = load()
  assert.equal(settings.provider, "claude")
  assert.equal(settings.provider_label, "Claude · example")
  assert.equal(settings.database, join(root, "db/台帳#1.sqlite3"))
  assert.equal(settings.schema_file, join(root, "schema.json"))
  assert.equal(settings.newline, "crlf")
  assert.equal(settings.sender.name_kana, "ﾃｽﾄ ｿｳｷﾝﾌｶ")
  assert.equal(settings.sender.account_number, "0012345")

  Object.assign(process.env, { AI_PROVIDER: "antigravity", AI_MODEL: "", INVOICE_DB: "" })
  const changed = load()
  assert.equal(changed.provider_label, "Antigravity / CLI")
  assert.equal(changed.database, join(root, ".local/invoices.sqlite3"))
  assert.equal(changed.newline, "crlf")
})

test("使えない値は、設定の名前を示して断る", (t) => {
  for (const [line, message] of [
    ["AI_PROVIDER=unknown", "AI_PROVIDER は chatgpt / claude / antigravity のいずれかです。"],
    ["AI_PROVIDER=toString", "AI_PROVIDER は"],
    ["ANTIGRAVITY_MODE=api", "ANTIGRAVITY_MODE は cli または sdk"],
    ["ZENGIN_NEWLINE=lf", "ZENGIN_NEWLINE は none または crlf"],
    ["INVOICE_DB=~someone/invoices.sqlite3", "INVOICE_DB の ~ の後にユーザー名は指定できません。"],
  ] as const) {
    const { load } = settingsIn(t, line)
    assert.throws(() => load(), refused(message))
  }
  const { load } = settingsIn(t, Buffer.from("AI_MODEL=\x83e\x83X\x83g", "latin1"))
  assert.throws(() => load(), refused("設定ファイル（.env）を読み込めません。"))
})

test("検証用では、通常の台帳、スキーマ、依頼人の設定を使わない", (t) => {
  const { root, load } = settingsIn(
    t,
    `
    AI_PROVIDER=claude
    INVOICE_DB=live.sqlite3
    INVOICE_DEMO_DB=live.sqlite3
    INVOICE_SCHEMA=live.json
    ZENGIN_NEWLINE=crlf
    ZENGIN_ACCOUNT_NUMBER=1234567
    ZENGIN_NAME_KANA=ﾎﾝﾊﾞﾝ
    `
  )
  Object.assign(process.env, { INVOICE_DB: "live.sqlite3", ZENGIN_CLIENT_CODE: "1234567890" })
  const settings = load({ demo: true })
  assert.equal(settings.demo, true)
  assert.equal(settings.provider, "claude")
  assert.equal(settings.database, join(root, ".local/demo/invoices.sqlite3"))
  assert.equal(settings.schema_file, DEFAULT_SCHEMA)
  assert.equal(settings.newline, "none")
  assert.deepEqual(settings.sender, {
    client_code: "0000000000",
    name_kana: "ﾃｽﾄ ｿｳｷﾝﾌｶ",
    bank_code: "0000",
    branch_code: "000",
    account_type: "1",
    account_number: "0000000",
  })

  process.env.INVOICE_DEMO_DB = "test/demo.sqlite3"
  assert.equal(load({ demo: true }).database, join(root, "test/demo.sqlite3"))
  assert.equal(load().database, join(root, "live.sqlite3"))
  assert.throws(
    () => load({ demo: true, db: "other.sqlite3" }),
    refused("検証用台帳を使うときは、別のデータベースを指定できません。")
  )
})

test("台帳の場所は、指定の方法ごとに決めた基準から実際のパスにする", (t) => {
  const { root, load } = settingsIn(t, "INVOICE_DB=~/ledger.sqlite3")
  assert.equal(load().database, join(realpathSync(homedir()), "ledger.sqlite3"))

  // コマンドで指定した台帳だけは、作業中のフォルダが基準になる。
  const other = temporaryFolder(t)
  process.chdir(other)
  assert.equal(load({ db: "new/ledger.sqlite3" }).database, join(other, "new/ledger.sqlite3"))

  mkdirSync(join(root, "actual"))
  symlinkSync(join(root, "actual"), join(root, "link"))
  process.env.INVOICE_DB = "link/new/ledger.sqlite3"
  assert.equal(load().database, join(root, "actual/new/ledger.sqlite3"))
  symlinkSync(root, join(other, "root"))
  assert.equal(load({ root: join(other, "root") }).root, root)
})

test("設定のフォルダは、引数、INVOICE_AGENT_ROOT の順に使う", (t) => {
  const { root, load } = settingsIn(t, "AI_MODEL=from-option")
  const { root: other } = settingsIn(t, "AI_MODEL=from-environment")
  process.env.INVOICE_AGENT_ROOT = other
  assert.equal(load().model, "from-option")
  assert.equal(loadSettings().model, "from-environment")
  assert.equal(loadSettings().root, other)
  assert.notEqual(root, other)
  assert.equal(applicationRoot(), APP)
})

test("送信先を切り替えると、別の送信先用のモデルを引き継がない", (t) => {
  const settings = settingsIn(t, "AI_MODEL=example").load()
  assert.equal(settings.provider_label, "ChatGPT / Codex · example")
  assert.equal(settings.using("chatgpt"), settings)
  assert.deepEqual(
    Object.keys(PROVIDERS).map((name) => settings.using(name).provider_label),
    ["ChatGPT / Codex · example", "Claude", "Antigravity / CLI"]
  )
  // sdk は Antigravity を通さないため、実際の送信先を示す。
  const vertex = settings.using("antigravity").with({ antigravity_mode: "sdk" })
  assert.equal(vertex.provider_label, "Google Vertex AI")
  assert.equal(vertex.with({ model: "test" }).provider_label, "Google Vertex AI · test")
  for (const name of ["", "openai", "toString"]) {
    assert.throws(() => settings.using(name), refused("AI_PROVIDER は"))
  }
})

test(".env を python-dotenv と同じ規則で読む", () => {
  const cases: [source: string, expected: Record<string, string>][] = [
    ["A=1\r\nB=2\rC=3", { A: "1", B: "2", C: "3" }],
    ["export A=1\n  B = 2  ", { A: "1", B: "2" }],
    ["A=x#1\nB=x #1\nC=#1\nD= #1", { A: "x#1", B: "x", C: "#1", D: "" }],
    [`A='x # "1"' # 注釈\nB="x # '1'"`, { A: 'x # "1"', B: "x # '1'" }],
    [String.raw`A='a\'b\n' ${"\n"}B="a\"b\tc\\"`, { A: String.raw`a'b\n`, B: 'a"b\tc\\' }],
    ['A="1\n2"\nB=3', { A: "1\n2", B: "3" }],
    ["A=1\nA=2\nB=a=b", { A: "2", B: "a=b" }],
    ["A=${HOME}\nB=$A", { A: "${HOME}", B: "$A" }],
    ["# A=1\n\nB\nC=3", { B: "", C: "3" }],
    ['A="1" x\nB="2\nC=3', { C: "3" }],
    ["'A B'=1", { "A B": "1" }],
  ]
  for (const [source, expected] of cases) {
    assert.deepEqual(Object.fromEntries(parseEnv(source)), expected, source)
  }
})
