/** 人が端末で使うコマンドが、以前と同じ指定で動き、同じ文で結果を返すことを確かめる。 */
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test, type TestContext } from "node:test"

import { Store } from "@invoice/core/store"
import { loadSchema } from "@invoice/schemas/server"

import { CLIENT, DATE, OTHER, SENDER } from "../../../packages/core/test/agent-fixture.ts"
import { Desk, downgrade, rowsOf } from "../../../packages/core/test/ledger-fixture.ts"
import { Terminal } from "./terminal.ts"

const ROOT = path.resolve(import.meta.dirname, "../../..")
const FIXTURES = path.join(ROOT, "tests/fixtures")
const PDF = path.join(FIXTURES, "demo.pdf")
const MASTER = fs.readFileSync(path.join(FIXTURES, "demo.csv"), "utf8")
const EXTRACTED = JSON.parse(fs.readFileSync(path.join(FIXTURES, "demo.json"), "utf8"))
const COMPANY = "架空商事株式会社"

/** 通常台帳を使う端末と、テスト用のファイルを置く関数。 */
function normalDesk(t: TestContext) {
  const terminal = new Terminal(t)
  const db = path.join(terminal.desk.folder, "通常.sqlite3")
  return {
    ...terminal,
    /** 成功したときの標準出力。 */
    async done(...args: unknown[]) {
      const { status, stdout, stderr } = await terminal.run(args, ["--db", db])
      assert.deepEqual([status, stderr], [0, ""])
      return stdout
    },
    /** 断られたときの標準エラー。 */
    async failed(...args: unknown[]) {
      const { status, stdout, stderr } = await terminal.run(args, ["--db", db])
      assert.deepEqual([status, stdout], [1, ""])
      return stderr
    },
    open: () => new Store(db),
    write(name: string, content: string | object) {
      const file = path.join(terminal.desk.folder, name)
      fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content))
      return file
    },
  }
}

test("一覧、内容、検査、マスターの結果を、以前と同じ文で返す", async (t) => {
  const { desk, run } = new Terminal(t)
  const [first, second] = [desk.approved("A-1"), desk.approved("A-2")]
  const unassigned = desk.add("C-1", { recipient: "登録のない会社", total: null })
  assert.deepEqual(await run(["list"]), {
    status: 0,
    stdout:
      `#${unassigned.id}  要確認  未分類  未入力  C-1.pdf\n` +
      `#${second.id}  確認済み  ${CLIENT}  1,100円  A-2.pdf\n` +
      `#${first.id}  確認済み  ${CLIENT}  1,100円  A-1.pdf\n`,
    stderr: "",
  })
  const shown = await run(["show", first.id])
  assert.equal(shown.stdout, `${JSON.stringify(first.data, null, 2)}\n`)

  // 以前からのコマンドでは、繰り返した指定は後の値を使う。
  const check = ["check", "--ids", first.id, "--date", "2028-02-28", "--date", DATE]
  assert.deepEqual(await run(check), {
    status: 0,
    stdout: `検査完了  ${DATE}  ${CLIENT}  1件  1,100円  480バイト\n`,
    stderr: "",
  })
  desk.export(first)
  assert.equal(
    (await run([...check, "--ids", first.id, second.id])).stdout,
    `検査完了  ${DATE}  ${CLIENT}  2件  2,200円  600バイト  うち再出力 1件\n`
  )
  assert.equal(desk.store.history().length, 1)

  const master = path.join(ROOT, "examples/customers.demo.csv")
  const before = rowsOf(desk.store.path)
  assert.equal(
    (await run(["customers", master, "--client", OTHER, "--client", CLIENT])).stdout,
    `請求先　${CLIENT}\n顧客口座 3件 → 3件  照合成功 1件  警告 0件  再確認 0件\n` +
      "プレビューのみ。--apply を指定すると反映します。\n"
  )
  assert.deepEqual(rowsOf(desk.store.path), before)
})

test("断る理由は、以前と同じ形で標準エラーに書く", async (t) => {
  const { desk, run } = new Terminal(t)
  const draft = desk.add("A-1")
  const unassigned = desk.add("C-1", { recipient: "登録のない会社" })
  const missing = path.join(desk.folder, "ない.csv")
  const cases: [unknown[], string][] = [
    [["show", 99], "エラー　請求書が見つかりません。\n"],
    [
      ["check", "--ids", unassigned.id, "--date", DATE],
      `エラー　請求書 #${unassigned.id} の請求先は未分類です。\n`,
    ],
    [
      ["check", "--ids", draft.id, "--date", DATE],
      `エラー　請求書 #${draft.id} は要確認のため出力対象にできません。\n`,
    ],
    [
      ["customers", missing, "--client", CLIENT],
      `エラー　ファイルを読み込めません。場所と権限を確認してください。${missing}\n`,
    ],
  ]
  for (const [args, stderr] of cases) {
    assert.deepEqual(await run(args), { status: 1, stdout: "", stderr })
  }

  const usage = await run(["check", "--date", DATE])
  assert.deepEqual([usage.status, usage.stdout], [2, ""])
  assert.equal(
    usage.stderr,
    "usage: pnpm -s cli check [-h] --ids IDS [IDS ...] --date DATE\n" +
      "pnpm -s cli check: error: the following arguments are required: --ids\n"
  )
  assert.match((await run([], [])).stderr, /error: the following arguments are required: action\n$/)
  assert.match((await run(["zengin"])).stderr, /argument action: invalid choice: 'zengin'/)

  // 内部の文、値、スタックは出さない。
  t.mock.method(Store.prototype, "summaries", () => {
    throw new Error("SELECT 内部", { cause: new TypeError("内部") })
  })
  assert.deepEqual(await run(["list"]), {
    status: 1,
    stdout: "",
    stderr: "エラー　処理中に問題が発生しました。Error < TypeError\n",
  })
})

test("取り込みごとのスキーマを、請求書と一緒に保存する", async (t) => {
  const { done, failed, open, write } = normalDesk(t)
  const schema = JSON.parse(
    JSON.stringify(
      loadSchema(path.join(ROOT, ".agents/skills/invoice-structure/references/invoice.schema.json"))
    )
  )
  schema.properties.cost_center = { type: ["string", "null"], title: "部門" }
  schema.required.push("cost_center")
  const custom = write("invoice.schema.json", schema)
  const data = { ...EXTRACTED, cost_center: "経理" }
  const supplied = write("抽出.json", data)
  assert.match(
    await failed("import", PDF, "--from-json", supplied),
    /^demo\.pdf {2}失敗 {2}.*指定スキーマに合いません/
  )
  assert.equal(
    await done("import", PDF, "--schema", custom, "--from-json", supplied),
    "#1 要確認  demo.pdf\n"
  )
  fs.rmSync(custom)
  assert.deepEqual(JSON.parse(await done("show", 1)), data)
  assert.deepEqual(open().get(1).schema, schema)

  // 登録済みのPDFにはスキーマを使わない。新しいPDFは、読めない理由を伝えて登録しない。
  const missing = ["--schema", custom, "--manual"]
  assert.equal(await done("import", PDF, ...missing), "#1 取込済み  demo.pdf\n")
  assert.match(
    await failed("import", path.join(FIXTURES, "masked.pdf"), ...missing),
    /^masked\.pdf {2}失敗 {2}指定したJSON Schemaを開けません/
  )
  assert.match(await failed("import", path.join(FIXTURES, "ない.pdf"), "--manual"), /^エラー　/)
  assert.equal(open().summaries().length, 1)
})

test("読めない抽出結果や、1件ではない指定では取り込まない", async (t) => {
  const { desk, done, failed, write } = normalDesk(t)
  const broken = write("壊れた.json", "{")
  const legacy = path.join(desk.folder, "sjis.json")
  fs.writeFileSync(legacy, Buffer.from([0x7b, 0x22, 0x8b, 0xe0, 0x22, 0x3a, 0x31, 0x7d]))
  const folder = path.join(desk.folder, "入力")
  fs.mkdirSync(folder)
  for (const name of ["a.pdf", "b.pdf"]) fs.copyFileSync(PDF, path.join(folder, name))
  const cases: [string, string, RegExp][] = [
    [PDF, broken, /抽出結果のJSONを読み込めません/],
    [PDF, legacy, /文字コードをUTF-8にして保存してください/],
    [PDF, path.join(desk.folder, "ない.json"), /ファイルを読み込めません/],
    [folder, write("よい.json", EXTRACTED), /--from-json ではPDFを1件指定してください/],
  ]
  for (const [source, supplied, message] of cases) {
    assert.match(await failed("import", source, "--from-json", supplied), message)
  }
  assert.equal(await done("list"), "")
})

test("フォルダの原本はパスだけを登録し、差し替えられた原本をAIに送らない", async (t) => {
  const { desk, done, open, run } = normalDesk(t)
  const nested = path.join(desk.folder, "入力", "12月")
  fs.mkdirSync(nested, { recursive: true })
  const original = path.join(nested, "元の請求書.pdf")
  fs.copyFileSync(PDF, original)
  assert.equal(
    await done("import", path.dirname(nested), "--manual"),
    "#1 要確認  元の請求書.pdf\n"
  )
  const store = open()
  assert.equal(store.get(1).source_path, original)
  assert.deepEqual(rowsOf(store.path).pages, [])

  const moved = path.join(nested, "移動先.pdf")
  fs.renameSync(original, moved)
  fs.copyFileSync(path.join(FIXTURES, "masked.pdf"), original)
  // 3社すべてを選べる。同じ指定は1回にまとめ、AI_MODEL は AI_PROVIDER の会社だけに使う。
  Object.assign(process.env, { AI_PROVIDER: "claude", AI_MODEL: "example" })
  const providers = ["claude", "chatgpt", "antigravity", "claude"]
  const compared = await run(
    ["compare", "--ids", 1, 1, "--providers", ...providers],
    ["--db", store.path]
  )
  assert.equal(
    compared.stdout,
    "#1  Claude · example  追加読取中\n" +
      "#1  ChatGPT / Codex  追加読取中\n" +
      "#1  Antigravity / CLI  追加読取中\n"
  )
  assert.match(compared.stderr, /^(#1 {2}失敗 {2}.*内容が変わって.*\n){3}$/)
  assert.equal(compared.status, 1)
  assert.deepEqual(store.get(1).readings, {})
  const unknown = await run(["compare", "--ids", 1, "--providers", "gemini"], [])
  assert.match(
    unknown.stderr,
    /invalid choice: 'gemini' \(choose from chatgpt, claude, antigravity\)/
  )
  assert.equal(unknown.status, 2)

  assert.equal(await done("import", moved, "--manual"), "#1 取込済み  移動先.pdf\n")
  assert.equal(store.get(1).source_path, moved)
  assert.equal(store.summaries().length, 1)
})

test("顧客マスターは、名前で指定した1社だけに反映する", async (t) => {
  const { done, failed, open, write } = normalDesk(t)
  const master = write("顧客.csv", MASTER.replaceAll(",0000,", ",9999,"))
  assert.match(await failed("customers", master, "--apply"), /請求先が未登録/)
  const store = open()
  const first = store.addClient({ name: "株式会社一番", aliases: ["一番"], sender: null })
  // 登録が1社だけのうちは、以前と同じ指定で使える。
  assert.match(await done("customers", master), /^請求先　株式会社一番\n.*\nプレビューのみ。/)
  assert.deepEqual(store.customers(first.id), [])
  const second = store.addClient({ name: "株式会社二番", aliases: ["共通"], sender: null })
  for (const option of [[], ["--client", "未登録"], ["--client", "番"]]) {
    assert.match(
      await failed("customers", master, "--apply", ...option),
      /登録済み　株式会社一番、株式会社二番\n$/
    )
  }
  const report = await done("customers", master, "--apply", "--client", "㈱二番 御中")
  assert.match(report, /^請求先　株式会社二番\n顧客口座 0件 → 1件 .*\nマスターを更新しました。\n$/)
  assert.deepEqual(
    [first, second].map(({ id }) => store.customers(id).length),
    [0, 1]
  )
  await done("customers", master, "--apply", "--client", "一番")
  assert.equal(store.customers(first.id).length, 1)
  store.updateClient(first.id, {
    name: "株式会社一番",
    aliases: ["共通"],
    sender: null,
    revision: 1,
  })
  assert.match(await failed("customers", master, "--client", "共通"), /1社指定/)
})

test("検査には、設定ではなく請求先に登録した依頼人を使う", async (t) => {
  const { done, failed, open, write } = normalDesk(t)
  const sender = { ...SENDER, bank_code: "9999" }
  for (const [key, value] of Object.entries(sender)) {
    process.env[`ZENGIN_${key.toUpperCase()}`] = value
  }
  const data = { ...EXTRACTED, bank_code: "9999" }
  await done("import", PDF, "--from-json", write("抽出.json", data))
  assert.equal(await done("list"), "#1  要確認  未分類  13,200円  demo.pdf\n")
  const check = ["check", "--ids", 1, "--date", "2028-02-29"]
  assert.match(await failed(...check), /#1 の請求先は未分類/)

  const store = open()
  const { id } = store.addClient({ name: COMPANY, aliases: [], sender: null })
  store.importCustomers(id, Buffer.from(MASTER.replaceAll(",0000,", ",9999,")), 0)
  const { revision } = store.get(1)
  store.save(1, { revision, data, amount: 13200, memo: "", approve: true })
  assert.match(await failed(...check), /依頼人が未設定/)
  store.updateClient(id, { name: COMPANY, aliases: [], sender, revision: 1 })
  assert.equal(await done(...check), `検査完了  2028-02-29  ${COMPANY}  1件  13,200円  480バイト\n`)
  store.changeStatus(1, { revision: store.get(1).revision, status: "paid" })
  assert.equal(await done("list"), `#1  支払い済み  ${COMPANY}  13,200円  demo.pdf\n`)
  assert.match(await failed(...check), /支払い済みのため出力対象/)
  assert.deepEqual(store.history(), [])
})

test("請求先ごとに分かれる前の台帳を開くと、設定の依頼人を引き継ぐ", async (t) => {
  const { run } = new Terminal(t)
  const desk = new Desk(t)
  desk.importMaster()
  desk.make("exported", "A-1")
  const { path: legacy } = downgrade(desk)
  process.env.INVOICE_DEMO_DB = legacy
  assert.deepEqual(await run(["list"]), {
    status: 0,
    stdout: `#1  出力済み  ${CLIENT}  1,100円  A-1.pdf\n`,
    stderr: "",
  })
  const [client] = new Store(legacy, { demo: true }).clients()
  assert.equal(client?.sender?.name_kana, "ﾃｽﾄ ｿｳｷﾝﾌｶ")
})
