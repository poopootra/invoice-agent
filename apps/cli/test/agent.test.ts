/** AIが画面を使わずに呼ぶコマンドが、画面と同じ台帳と検査を使い、結果をJSONだけで返すことを確かめる。 */
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"

import { Store } from "@invoice/core/store"
import { TOOLS } from "@invoice/mcp/tools"

import {
  CLIENT,
  DATE,
  OTHER,
  OTHER_ALIAS,
  SENDER,
  ledgerState,
} from "../../../packages/core/test/agent-fixture.ts"
import { Terminal } from "./terminal.ts"

test("名前で会社を選び、検査した内容のまま作成し、履歴から再取得する", async (t) => {
  const { desk, ask } = new Terminal(t)
  const [first, second] = [desk.approved("A-1"), desk.approved("A-2")]
  desk.add("A-3")
  desk.approved("B-1", { recipient: OTHER })
  const client_id = desk.client.id

  const { clients, demo } = await ask("list_clients")
  assert.deepEqual(
    clients.map(({ id, name, aliases }: typeof desk.client) => [id, name, aliases]),
    [
      [client_id, CLIENT, []],
      [desk.other.id, OTHER, [OTHER_ALIAS]],
    ]
  )
  assert.equal(demo, true)

  const before = ledgerState(desk.store)
  const preview = await ask("preview_zengin", "--client", "㈱見本商事 御中", "--date", DATE)
  assert.deepEqual([preview.client_id, preview.invoice_ids], [client_id, [first.id, second.id]])
  assert.deepEqual(ledgerState(desk.store), before)
  assert.ok(!fs.existsSync(desk.exports))

  // 会社を名前で検査し、IDで作成しても、同じ対象として扱う。
  const target = ["--client-id", client_id, "--date", DATE, "--preview-id", preview.preview_id]
  const created = await ask("export_zengin", ...target, "--confirm")
  const [name, content] = desk.store.download(created.batch_id)
  assert.deepEqual([created.path, created.saved], [path.join(desk.exports, name), true])
  assert.deepEqual(fs.readFileSync(created.path), content)
  for (const key of ["client_id", "transfer_date", "invoice_ids", "count", "total", "bytes"]) {
    assert.deepEqual(created[key], preview[key], key)
  }
  assert.deepEqual(
    desk.store.summaries().map(({ status }) => status),
    ["approved", "draft", "exported", "exported"]
  )

  const { exports } = await ask("list_exports", "--client-id", client_id)
  assert.deepEqual([exports[0].batch_id, exports[0].total], [created.batch_id, 2200])
  assert.deepEqual((await ask("list_exports", "--client", OTHER_ALIAS)).exports, [])
  assert.equal((await ask("list_exports")).count, 1)

  const after = ledgerState(desk.store)
  const folder = path.join(desk.folder, "銀行に渡す分")
  const download = ["download_zengin", "--batch-id", created.batch_id, "--output-dir", folder]
  const saved = await ask(...download)
  assert.deepEqual([saved.path, saved.created], [path.join(folder, name), true])
  assert.deepEqual(fs.readFileSync(saved.path), content)
  // 同じ内容で保存済みなら成功とし、その場所を返す。
  assert.deepEqual(await ask(...download), { ...saved, created: false })
  assert.deepEqual(ledgerState(desk.store), after)
})

test("会社、状態、語句で請求書を絞り込む", async (t) => {
  const { desk, ask } = new Terminal(t)
  desk.approved("A-1")
  desk.approved("A-2")
  desk.add("A-3")
  desk.approved("B-1", { recipient: OTHER })
  desk.add("C-1", { recipient: "登録のない会社" })
  const cases: [unknown[], string[]][] = [
    [[], ["C-1", "B-1", "A-3", "A-2", "A-1"]],
    [
      ["--client-id", desk.client.id],
      ["A-3", "A-2", "A-1"],
    ],
    [["--client", OTHER_ALIAS], ["B-1"]],
    [["--unassigned"], ["C-1"]],
    [
      ["--status", "approved"],
      ["B-1", "A-2", "A-1"],
    ],
    [["--client", CLIENT, "--status", "draft"], ["A-3"]],
    [["--query", "ａ－1"], ["A-1"]],
  ]
  for (const [options, numbers] of cases) {
    const { invoices } = await ask("list_invoice", ...options)
    const found = invoices.map((row: { invoice_number: string }) => row.invoice_number)
    assert.deepEqual(found, numbers, options.join(" "))
  }
})

test("足りない、省いた、重なった、あいまいな指定では、台帳を開かない", async (t) => {
  const { desk, refused } = new Terminal(t)
  // 開けば別の誤りになる。
  fs.writeFileSync(desk.store.path, "not a database".repeat(100))
  const company = ["--client-id", 1]
  const date = ["--date", DATE]
  const target = [...company, ...date]
  const approved = ["--preview-id", "x", "--confirm"]
  const whole = ["export_zengin", ...target, ...approved]
  const cases: [unknown[], string][] = [
    [whole.slice(0, -1), "required: --confirm"],
    [[...whole.slice(0, -1), "--conf"], "required: --confirm"],
    [[...whole, "--allow"], "unrecognized arguments: --allow"],
    [["export_zengin", ...target, "--confirm"], "required: --preview-id"],
    [["export_zengin", ...company, ...approved], "required: --date"],
    [
      ["export_zengin", ...date, ...approved],
      "one of the arguments --client-id --client is required",
    ],
    [[...whole, "--client", CLIENT], "not allowed with argument --client-id"],
    [[...whole, "--ids"], "expected at least one argument"],
    ...[0, -1, "1,2", "2.0", "", "1_0", "１"].map((id): [unknown[], string] => [
      [...whole, "--ids", 1, id],
      "argument --ids: 1以上の整数を指定してください。",
    ]),
    [[...whole, "--output-dir", ""], "保存先のフォルダを指定してください。"],
    [[...whole, "--demo"], "unrecognized arguments: --demo"],
    [["preview_zengin", ...date], "one of the arguments --client-id --client is required"],
    [["preview_zengin", ...company], "required: --date"],
    [["list_invoice", ...company, "--unassigned"], "not allowed with argument --client-id"],
    [["list_invoice", "--status", "確認済み"], "invalid choice: '確認済み'"],
    [["download_zengin"], "required: --batch-id"],
    [["mcp", "--db", "other.sqlite3"], "unrecognized arguments: --db"],
  ]

  // 後の値だけを使うと、別の会社や振込指定日で成功してしまう。
  const folder = ["--output-dir", desk.exports]
  const singles: [string, unknown[][], unknown[]?][] = [
    ["list_invoice", [company, ["--status", "draft"], ["--query", "A"]]],
    ["list_exports", [["--client", CLIENT]]],
    ["preview_zengin", [["--client", CLIENT], date]],
    ["export_zengin", [company, date, ["--preview-id", "x"], folder], ["--confirm"]],
    ["download_zengin", [["--batch-id", 1], folder]],
    ["mcp", [folder]],
  ]
  for (const [command, options, flags = []] of singles) {
    for (const again of options) {
      cases.push([
        [command, ...options.flat(), ...flags, ...again],
        `argument ${again[0]}: 指定できるのは1回だけです。`,
      ])
    }
  }
  for (const [args, message] of cases) {
    const problem = await refused(args, "usage", 2)
    assert.ok(problem.error.startsWith("コマンドの指定を確認してください。"))
    assert.ok(problem.error.includes(message), problem.error)
    assert.match(problem.usage, /^usage: pnpm -s cli /)
  }

  for (const [ledger, message] of [
    [["--demo", "--db", "x"], "argument --db: not allowed with argument --demo"],
    [["--db", "x", "--db", "y"], "argument --db: 指定できるのは1回だけです。"],
    [["--db", ""], "データベースのパスを指定してください。"],
  ] as const) {
    for (const command of ["list_clients", "mcp"]) {
      const problem = await refused([command], "usage", 2, [...ledger])
      assert.ok(problem.error.includes(message), problem.error)
    }
  }
  assert.ok(!fs.existsSync(desk.exports))
})

test("分けて指定した請求書IDは、まとめて対象にする", async (t) => {
  const { desk, ask } = new Terminal(t)
  const [first, second] = [desk.approved("A-1").id, desk.approved("A-2").id]
  const target = ["preview_zengin", "--client-id", desk.client.id, "--date", DATE]
  const together = await ask(...target, "--ids", first, second)
  assert.deepEqual(together.invoice_ids, [first, second])
  assert.deepEqual(await ask(...target, "--ids", second, "--ids", first), together)
})

test("会社を推測しない", async (t) => {
  const { desk, refused } = new Terminal(t)
  desk.store.updateClient(desk.client.id, {
    name: CLIENT,
    aliases: ["共通"],
    sender: SENDER,
    revision: 1,
  })
  desk.store.updateClient(desk.other.id, {
    name: OTHER,
    aliases: ["共通"],
    sender: desk.other.sender,
    revision: 1,
  })
  const cases: [unknown[], string, string][] = [
    [["--client", "共通"], "invalid", `登録済み　${CLIENT}、${OTHER}`],
    [["--client", "株式会社テスト"], "invalid", "1社指定"],
    [["--client", ""], "invalid", "1社指定"],
    [["--client-id", 99], "not_found", "#99"],
  ]
  for (const [option, code, message] of cases) {
    for (const command of [
      ["list_invoice"],
      ["list_exports"],
      ["preview_zengin", "--date", DATE],
    ]) {
      const problem = await refused([...command, ...option], code)
      assert.deepEqual(Object.keys(problem), ["error", "code"])
      assert.ok(problem.error.includes(message), problem.error)
    }
  }
})

test("検査した内容だけを出力し、再出力には明示した同意が必要", async (t) => {
  const { desk, ask, refused } = new Terminal(t)
  const [first, second] = [desk.approved("A-1").id, desk.approved("A-2").id]
  const draft = desk.add("A-3")
  const target = ["--client-id", desk.client.id, "--date", DATE]
  const request = (options: unknown[], { preview_id }: { preview_id: string }) => [
    ...["export_zengin", ...options, "--preview-id", preview_id, "--confirm"],
  ]

  const stale = await ask("preview_zengin", ...target)
  desk.save(draft)
  const changed = await refused(request(target, stale), "conflict")
  assert.match(changed.error, /もう一度プレビュー/)
  assert.deepEqual(desk.store.history(), [])

  const named = [...target, "--ids", second, first]
  await ask(...request(named, await ask("preview_zengin", ...named)))
  // IDを省くと、出力した請求書は対象に入らない。
  assert.deepEqual((await ask("preview_zengin", ...target)).invoice_ids, [draft.id])

  const again = await ask("preview_zengin", ...named)
  assert.equal(again.reexport_count, 2)
  const before = ledgerState(desk.store)
  const problem = await refused(request(named, again), "conflict")
  assert.match(problem.error, /出力したことのある請求書が2件/)
  assert.deepEqual(ledgerState(desk.store), before)
  const repeated = await ask(...request(named, again), "--allow-reexport")
  assert.deepEqual([repeated.reexport_count, desk.store.history().length], [2, 2])
  await refused(["download_zengin", "--batch-id", 99], "not_found")
})

test("記録した後に保存できなければ、出力番号と再取得の方法を返す", async (t) => {
  const { desk, ask, refused } = new Terminal(t)
  const ids = [desk.approved("A-1").id, desk.approved("A-2").id]
  const target = ["--client-id", desk.client.id, "--date", DATE]
  const { preview_id } = await ask("preview_zengin", ...target)
  const { mock } = t.mock.method(Store.prototype, "download", () => {
    throw Object.assign(new Error("内部"), { errno: -28, syscall: "write" })
  })
  const request = ["export_zengin", ...target, "--preview-id", preview_id, "--confirm"]
  const problem = await refused(request, "not_saved")
  mock.restore()
  const [recorded] = desk.store.history()
  assert.deepEqual(
    [problem.batch_id, problem.path, problem.saved, problem.invoice_ids],
    [recorded?.id, null, false, ids]
  )
  assert.match(problem.error, /もう一度作成せず/)

  const saved = await ask("download_zengin", "--batch-id", problem.batch_id)
  assert.deepEqual(fs.readFileSync(saved.path), desk.store.download(problem.batch_id)[1])
  assert.deepEqual(desk.store.history(), [recorded])
})

test("開けない台帳と想定外の失敗は、内部の文を含めずに知らせる", async (t) => {
  const { desk, refused } = new Terminal(t)
  const broken = path.join(desk.folder, "broken.sqlite3")
  fs.writeFileSync(broken, "not a database".repeat(100))
  for (const command of ["list_clients", "mcp"]) {
    const mixed = await refused([command], "invalid", 1, ["--db", desk.store.path])
    assert.match(mixed.error, /別々のファイル/)
    const { error } = await refused([command], "unavailable", 1, ["--db", broken])
    assert.equal(error, "データにアクセスできません。保存先と空き容量を確認してください。")
  }
  t.mock.method(Store.prototype, "summaries", () => {
    throw new Error("SELECT 内部", { cause: new TypeError("内部") })
  })
  assert.deepEqual(await refused(["list_invoice"], "unexpected"), {
    error: "処理中に問題が発生しました。Error < TypeError",
    code: "unexpected",
  })
})

test("使い方には、書き方とMCPと同じ説明を表示する", async (t) => {
  const { run } = new Terminal(t)
  for (const [name, { description }] of Object.entries(TOOLS)) {
    const { status, stdout, stderr } = await run([name, "--help"])
    assert.deepEqual([status, stderr], [0, ""])
    assert.ok(stdout.startsWith(`usage: pnpm -s cli ${name} [-h]`), stdout)
    assert.ok(stdout.includes(description))
  }
  const { stdout } = await run(["--help"], [])
  for (const name of [...Object.keys(TOOLS), "mcp", "serve", "import", "check"]) {
    assert.match(stdout, new RegExp(`^  ${name} `, "m"))
  }
})
