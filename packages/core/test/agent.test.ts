/** 画面を使わない一覧と全銀出力を、画面と同じ検査で、1社ずつ、確かめた内容のまま行う。 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import path from "node:path"
import { test, type TestContext } from "node:test"

import { Conflict, LookupError, ValidationError } from "@invoice/schemas"

import { InvoiceTools, describe, errorKind } from "../src/agent.ts"
import { Store } from "../src/store.ts"
import {
  AgentDesk,
  CLIENT,
  DATE,
  OTHER,
  OTHER_ALIAS,
  SENDER,
  TRANSFER_DATE,
  assertPrivate,
  ledgerState,
} from "./agent-fixture.ts"
import { DEMO_CSV, REGISTERED_KANA, refused, rowsOf } from "./ledger-fixture.ts"

const WORKER = path.join(import.meta.dirname, "agent-worker.ts")
const notFound = (message: string) => (error: unknown) =>
  error instanceof LookupError && error.message.includes(message)

function mode(file: string): number {
  return fs.statSync(file).mode & 0o777
}

/** Node.js がファイルの操作で出す例外。文に場所を含む。 */
function systemError(code: string, syscall: string): Error {
  return Object.assign(new Error(`${code}: 内部の文, ${syscall} '/内部'`), {
    code,
    syscall,
    errno: -1,
  })
}

test("請求先ごとに、出力できる件数と金額を、依頼人の情報を含めずに返す", (t) => {
  const desk = new AgentDesk(t)
  desk.everyState()
  desk.store.addClient({ name: "合同会社テスト山手", aliases: [], sender: null })
  const result = desk.tools.listClients()
  assert.deepEqual(result.clients[0], {
    id: desk.client.id,
    name: CLIENT,
    aliases: [],
    sender_configured: true,
    invoice_counts: {
      draft: 1,
      approved_unexported: 1,
      approved_exported_before: 1,
      exported: 1,
      paid: 1,
    },
    approved_unexported_amount: 1000,
  })
  assert.deepEqual(
    result.clients
      .slice(1)
      .map((client) => [client.name, client.aliases, client.sender_configured]),
    [
      [OTHER, [OTHER_ALIAS], true],
      ["合同会社テスト山手", [], false],
    ]
  )
  assert.deepEqual([result.unassigned_count, result.demo], [1, true])
  assertPrivate(result)
})

test("原本を読まずに、請求先、状態、語句で請求書を探す", (t) => {
  const desk = new AgentDesk(t)
  const made = desk.everyState()
  for (const file of fs.readdirSync(desk.folder)) {
    if (file.endsWith(".pdf")) fs.rmSync(path.join(desk.folder, file))
  }
  type Name = keyof typeof made
  const cases: [object, Name[]][] = [
    [{}, Object.keys(made) as Name[]],
    [{ client_id: desk.other.id }, ["other"]],
    [{ status: "approved" }, ["other", "new", "returned"]],
    [{ client_id: desk.client.id, status: "approved" }, ["new", "returned"]],
    [{ unassigned: true }, ["unassigned"]],
    [{ unassigned: true, status: "approved" }, []],
    // 省略できる引数は、null でも省略と同じ。
    [{ client_id: null, status: null, query: null, unassigned: true }, ["unassigned"]],
    [{ query: "　ｄｒａｆｔ " }, ["draft"]],
    [{ query: "未登録" }, ["unassigned"]],
    [{ query: OTHER_ALIAS }, ["other"]],
    [{ query: "テスト港南" }, ["other"]],
    [{ query: "あおば", status: "exported" }, ["exported"]],
    [{ query: "該当なし" }, []],
  ]
  for (const [options, names] of cases) {
    const result = desk.tools.listInvoice(options)
    const expected = names.map((name) => made[name].id).sort((a, b) => b - a)
    assert.deepEqual(
      result.invoices.map(({ id }) => id),
      expected,
      JSON.stringify(options)
    )
    assert.equal(result.count, names.length)
    assertPrivate(result)
  }

  // 請求額と、入力済みの振込額を分けて合計する。
  const result = desk.tools.listInvoice({ client_id: desk.client.id })
  assert.deepEqual([result.amount_sum, result.total_sum], [3200, 5500])
})

test("あいまいな絞り込みは、型を変換せずに断る", (t) => {
  const desk = new AgentDesk(t)
  const cases = [
    ...[true, "1", 1.5, 0, -1, 2 ** 53, NaN, [1]].map((client_id) => ({ client_id })),
    ...["", "確認済み", "Approved", "toString", ["approved"], 1].map((status) => ({ status })),
    ...[1, "true", null].map((unassigned) => ({ unassigned })),
    { query: 1 },
    { client_id: desk.client.id, unassigned: true },
  ]
  for (const options of cases) {
    assert.throws(() => desk.tools.listInvoice(options), ValidationError, JSON.stringify(options))
  }
  assert.throws(() => desk.tools.listInvoice({ client_id: 99 }), notFound("#99"))
  assert.throws(() => desk.tools.listExports(99), notFound("#99"))
  assert.throws(() => desk.tools.listExports("1"), ValidationError)
})

test("検査は、1社の確認済みで一度も出力していないものだけを対象にし、何も書かない", (t) => {
  const desk = new AgentDesk(t)
  const made = desk.everyState()
  // 対象の1件のほかは、原本がなくても検査できる。
  for (const file of fs.readdirSync(desk.folder)) {
    if (file.endsWith(".pdf") && !["NEW.pdf", "OTHER.pdf"].includes(file)) {
      fs.rmSync(path.join(desk.folder, file))
    }
  }
  const files = fs.readdirSync(desk.folder)
  const content = fs.readFileSync(desk.store.path)
  const result = desk.tools.previewZengin({ client_id: desk.client.id, transfer_date: DATE })
  assert.deepEqual(fs.readdirSync(desk.folder), files)
  assert.deepEqual(fs.readFileSync(desk.store.path), content)

  const { preview_id, invoices, ...summary } = result
  assert.match(preview_id, /^[0-9a-f]{32}$/)
  assert.deepEqual(summary, {
    client_id: desk.client.id,
    client_name: CLIENT,
    transfer_date: DATE,
    invoice_ids: [made.new.id],
    count: 1,
    total: 1000,
    bytes: 480,
    reexport_count: 0,
    excluded_counts: {
      draft: 1,
      approved_unexported: 0,
      approved_exported_before: 1,
      exported: 1,
      paid: 1,
    },
    unassigned_count: 1,
    demo: true,
  })
  assert.equal(invoices.length, 1)
  assertPrivate(result)

  const other = desk.tools.previewZengin({ client_id: desk.other.id, transfer_date: DATE })
  assert.deepEqual(other.invoice_ids, [made.other.id])
  assert.deepEqual(new Set(Object.values(other.excluded_counts)), new Set([0]))
})

test("検査で、振込額と請求額の差と、過去の出力が分かる", (t) => {
  const desk = new AgentDesk(t)
  const bill = desk.discounted("DISCOUNT")
  const first = desk.export(desk.approved("AGAIN"))
  const again = desk.export(first, { transfer_date: "2027-01-08", allow_reexport: true })
  const result = desk.tools.previewZengin({
    client_id: desk.client.id,
    transfer_date: DATE,
    invoice_ids: [again.id, bill.id],
  })
  assert.deepEqual([result.invoice_ids, result.total], [[bill.id, again.id], 2100])
  assert.equal(result.reexport_count, 1)
  assert.deepEqual(result.invoices, [
    {
      id: bill.id,
      issuer: "株式会社あおば映像",
      invoice_number: "DISCOUNT",
      due_on: null,
      status: "approved",
      amount: 1000,
      invoice_total: 1100,
      past_exports: [],
    },
    {
      id: again.id,
      issuer: "株式会社あおば映像",
      invoice_number: "AGAIN",
      due_on: null,
      status: "exported",
      amount: 1100,
      invoice_total: 1100,
      past_exports: [
        { batch_id: 2, transfer_date: "2027-01-08" },
        { batch_id: 1, transfer_date: TRANSFER_DATE },
      ],
    },
  ])
})

test("あいまいな対象と日付は、検査の時点で断る", (t) => {
  const desk = new AgentDesk(t)
  const made = desk.everyState()
  const client_id = desk.client.id
  const { id } = made.new
  const preview = (invoice_ids: unknown, transfer_date: unknown = DATE) =>
    desk.tools.previewZengin({ client_id, transfer_date, invoice_ids })

  const targets: [string, unknown[]][] = [
    ["1件以上の一覧", [[], new Set([id]), String(id), id, true]],
    ["請求書IDは1以上の整数", [[true], ["1"], [1.5], [0], [-1], [2 ** 53], [null], [[id]]]],
    ["複数回", [[id, id]]],
  ]
  for (const [message, values] of targets) {
    for (const ids of values) assert.throws(() => preview(ids), refused(message))
  }
  const dates = [
    ...["2027-1-15", "2027/01/15", "20270115", "2027-02-30", "２０２７-01-15", `${DATE}\n`],
    ...["", undefined, null, 20270115, new Date(DATE)],
  ]
  for (const date of dates) {
    assert.throws(
      () => desk.tools.previewZengin({ client_id, transfer_date: date }),
      refused("YYYY-MM-DD")
    )
  }

  assert.throws(() => preview([id, 98, 99]), notFound("#98、#99"))
  assert.throws(
    () => preview([id, made.other.id]),
    refused(`「${OTHER}」です。全銀ファイルは1社ずつ`)
  )
  assert.throws(() => preview([made.unassigned.id]), refused("要確認", Conflict))
  assert.throws(() => preview([made.draft.id]), refused("要確認", Conflict))
  assert.throws(() => preview([made.paid.id]), refused("支払い済み", Conflict))
  assert.throws(
    () => desk.tools.previewZengin({ client_id: 99, transfer_date: DATE }),
    notFound("請求先 #99")
  )

  const empty = desk.store.addClient({ name: "合同会社テスト山手", aliases: [], sender: null })
  const target = { client_id: empty.id, transfer_date: DATE }
  assert.throws(
    () => desk.tools.previewZengin(target),
    refused("未出力の確認済みの請求書がありません")
  )
  desk.importMaster(empty)
  desk.approved("NO-SENDER", { recipient: "合同会社テスト山手" })
  assert.throws(() => desk.tools.previewZengin(target), refused("依頼人が未設定"))
})

test("確認IDは別の接続と別の書き方でも使え、別の台帳では使えない", (t) => {
  const desk = new AgentDesk(t)
  const ids = ["A", "B"].map((number) => desk.approved(number).id)
  const target = { client_id: desk.client.id, transfer_date: DATE }
  const { preview_id, ...preview } = desk.tools.previewZengin(target)

  const copy = path.join(desk.folder, "copy.sqlite3")
  fs.copyFileSync(desk.store.path, copy)
  const copied = new InvoiceTools(new Store(copy, { demo: true }), { newline: "none" })
  const { preview_id: another, ...same } = copied.previewZengin(target)
  assert.notEqual(another, preview_id)
  assert.deepEqual(same, preview)

  // 台帳を指すリンクと相対パスから開いても、同じ台帳とみなす。
  const link = path.join(desk.folder, "link.sqlite3")
  fs.symlinkSync(desk.store.path, link)
  const relative = (name: string) => path.relative(process.cwd(), path.join(desk.folder, name))
  const tools = new InvoiceTools(
    new Store(relative("link.sqlite3"), { demo: true }),
    { newline: "none" },
    relative("saved")
  )
  // 省略した時と同じ対象なら、書き方と順番は問わない。
  const result = tools.exportZengin({
    ...target,
    preview_id,
    confirmed: true,
    invoice_ids: ids.reverse(),
  })
  assert.equal(path.dirname(result.path ?? ""), path.join(desk.folder, "saved"))
})

test("検査の後に変わったものが1つでもあれば、出力しない", (t) => {
  const desk = new AgentDesk(t)
  const [first, second] = ["A", "B"].map((number) => desk.approved(number).id)
  assert.ok(first && second)
  const client_id = desk.client.id
  const update = (changes: object) => {
    const client = desk.store.clients().find(({ id }) => id === client_id)
    assert.ok(client)
    desk.store.updateClient(client_id, { ...client, ...changes })
  }
  const holder = Buffer.from(DEMO_CSV.toString().replaceAll(REGISTERED_KANA, "ｶ)ﾍﾞﾂﾒｲｷﾞ"))
  const crlf = new InvoiceTools(desk.store, { newline: "crlf" })
  const again = "もう一度プレビュー"
  const cases: [string, string | RegExp, object, (() => void)?, InvoiceTools?][] = [
    ["振込指定日", again, { transfer_date: "2027-01-18" }],
    ["対象を絞った", again, { invoice_ids: [first] }],
    ["ほかの会社", again, { client_id: desk.other.id }],
    ["対象が増えた", again, {}, () => desk.approved("C")],
    ["保存し直した", again, {}, () => desk.save(desk.store.get(first))],
    ["要確認に戻した", again, {}, () => desk.move(desk.store.get(second), "draft")],
    ["別名", again, {}, () => update({ aliases: ["見本"] })],
    ["依頼人", again, {}, () => update({ sender: { ...SENDER, account_number: "1" } })],
    ["改行", again, {}, undefined, crlf],
    ["依頼人なし", "依頼人が未設定", {}, () => update({ sender: null })],
    ["名義", /未出力の確認済み.*ありません/, {}, () => desk.importMaster(undefined, holder)],
    [
      "原本",
      "元のPDFの内容が変わっています",
      {},
      () => fs.writeFileSync(desk.store.get(first).source_path ?? "", "%PDF-1.4 replaced"),
    ],
  ]
  for (const [label, message, changed, change, tools = desk.tools] of cases) {
    // 前の変更を元に戻し、どの会社にも出力できる請求書がある状態で確かめる。
    update({ sender: SENDER })
    desk.importMaster()
    for (const row of desk.store.summaries()) {
      if (row.status === "draft") desk.save(desk.store.get(row.id))
    }
    desk.approved(`OTHER-${label}`, { recipient: OTHER })
    const target = { client_id, transfer_date: DATE }
    const { preview_id } = desk.tools.previewZengin(target)
    change?.()
    assert.throws(
      () => tools.exportZengin({ ...target, ...changed, preview_id, confirmed: true }),
      refused(message),
      label
    )
  }
  assert.deepEqual(desk.store.history(), [])
  assert.ok(!fs.existsSync(desk.exports))
})

test("確認の印と確認IDがそろわなければ、何も記録しない", (t) => {
  const desk = new AgentDesk(t)
  desk.approved("A")
  const target = { client_id: desk.client.id, transfer_date: DATE }
  const { preview_id } = desk.tools.previewZengin(target)
  const before = rowsOf(desk.store.path)
  const attempt = (options: object) =>
    desk.tools.exportZengin({ ...target, preview_id, confirmed: true, ...options })
  for (const confirmed of [false, null, undefined, 1, "true"]) {
    assert.throws(() => attempt({ confirmed }), refused("確かめて"))
  }
  const wrong = [
    "",
    null,
    0,
    preview_id.slice(0, -1),
    `${preview_id.toUpperCase()} `,
    "0".repeat(32),
  ]
  for (const preview_id of wrong) {
    assert.throws(() => attempt({ preview_id }), refused("もう一度", Conflict))
  }
  for (const allow_reexport of [null, 1, "true"]) {
    assert.throws(() => attempt({ allow_reexport }), refused("再出力"))
  }
  assert.deepEqual(rowsOf(desk.store.path), before)
  assert.ok(!fs.existsSync(desk.exports))
})

test("出力で変わるのは、選んだ請求書と履歴だけで、画面と同じファイルになる", (t) => {
  const desk = new AgentDesk(t)
  const made = desk.everyState()
  const chosen = [made.new.id, desk.approved("SECOND").id]
  // 同じ台帳の複製で、画面と同じ手順のファイルを作っておく。
  const copy = path.join(desk.folder, "screen.sqlite3")
  fs.copyFileSync(desk.store.path, copy)
  const screen = new Store(copy, { demo: true })
  const expected = screen.batch({
    ...desk.request(chosen.map((id) => screen.get(id))),
    transfer_date: DATE,
    commit: true,
  })
  const before = rowsOf(desk.store.path)
  const mask = process.umask(0o022)
  t.after(() => process.umask(mask))
  const result = desk.create()

  const saved = path.join(desk.exports, `TEST-zengin-${DATE}-${expected.id}.dat`)
  assert.deepEqual(result, {
    batch_id: expected.id,
    client_id: desk.client.id,
    client_name: CLIENT,
    transfer_date: DATE,
    invoice_ids: chosen,
    demo: true,
    count: 2,
    total: 2100,
    bytes: 600,
    reexport_count: 0,
    path: saved,
    saved: true,
  })
  assert.deepEqual([path.basename(saved), fs.readFileSync(saved)], screen.download(expected.id))
  assert.deepEqual([mode(saved), mode(desk.exports)], [0o600, 0o700])
  assert.deepEqual(fs.readdirSync(desk.exports), [path.basename(saved)])

  const after = rowsOf(desk.store.path)
  const { invoices: old = [], batches = [], batch_invoices = [], ...others } = before
  const { invoices = [], batches: recorded, batch_invoices: members, ...rest } = after
  assert.deepEqual(rest, others)
  assert.deepEqual(recorded?.slice(0, -1), batches)
  assert.deepEqual(members?.slice(0, -2), batch_invoices)
  assert.deepEqual(
    invoices.map((row) => ({ ...row })),
    old.map((row, index) => ({
      ...row,
      ...(chosen.includes(Number(row.id)) && {
        status: "exported",
        batch_id: expected.id,
        revision: Number(row.revision) + 1,
        updated_at: invoices[index]?.updated_at,
      }),
    }))
  )
})

test("確定する直前に画面から出力されていれば、二重に出力しない", (t) => {
  const desk = new AgentDesk(t)
  desk.approved("A")
  const { batch } = Store.prototype
  t.mock.method(
    Store.prototype,
    "batch",
    function (this: Store, input: Parameters<Store["batch"]>[0]) {
      // 照合が終わってから確定するまでの間に、画面から出力する。
      if (input.commit) batch.call(this, input)
      return batch.call(this, input)
    }
  )
  assert.throws(() => desk.create(), Conflict)
  assert.equal(desk.store.history().length, 1)
  assert.deepEqual(fs.readdirSync(desk.exports), [])
})

test("再出力には、請求書IDの指定と同意の両方が必要", (t) => {
  const desk = new AgentDesk(t)
  const made = desk.everyState()
  const past = [made.exported.id, made.returned.id]
  // 省略時は、同意があっても過去に出力した請求書を加えない。
  const result = desk.create(undefined, { allow_reexport: true })
  assert.deepEqual([result.count, result.reexport_count], [1, 0])
  assert.ok(result.path)
  const first = fs.readFileSync(result.path)
  const before = rowsOf(desk.store.path)
  assert.throws(
    () => desk.create(undefined, { allow_reexport: true }),
    refused("未出力の確認済みの請求書がありません")
  )
  assert.throws(() => desk.create(past), refused("2件あります", Conflict))
  assert.deepEqual(rowsOf(desk.store.path), before)

  const again = desk.create(past, { allow_reexport: true })
  assert.deepEqual([again.count, again.reexport_count], [2, 2])
  assert.equal(again.batch_id, result.batch_id + 1)
  assert.deepEqual(fs.readFileSync(result.path), first)
  assert.deepEqual(desk.store.download(result.batch_id)[1], first)
})

test("使えない保存先は、出力を記録する前に断る", (t) => {
  const desk = new AgentDesk(t)
  desk.approved("A")
  const file = path.join(desk.folder, "file")
  fs.writeFileSync(file, "keep")
  const locked = path.join(desk.folder, "locked")
  fs.mkdirSync(locked, { mode: 0o500 })
  const before = rowsOf(desk.store.path)
  // 管理者は書き込みを禁止したフォルダにも書ける。
  const destinations = [file, path.join(file, "inside"), ...(process.geteuid?.() ? [locked] : [])]
  for (const destination of destinations) {
    const tools = new InvoiceTools(desk.store, { newline: "none" }, destination)
    assert.throws(
      () => desk.create(undefined, {}, tools),
      refused("保存先のフォルダを使用できません")
    )
  }

  // USBメモリの形式などでハードリンクを使えない保存先も、記録する前に断る。
  const link = t.mock.method(fs, "linkSync", () => {
    throw systemError("EPERM", "link")
  })
  assert.throws(() => desk.create(), refused("保存先のフォルダを使用できません"))
  link.mock.restore()
  assert.deepEqual(fs.readdirSync(desk.exports), [])

  const target = path.join(desk.exports, `TEST-zengin-${DATE}-1.dat`)
  for (const occupy of [
    () => fs.writeFileSync(target, "other"),
    () => fs.symlinkSync(file, target),
    () => fs.symlinkSync(path.join(desk.folder, "missing"), target),
  ]) {
    occupy()
    assert.throws(() => desk.create(), refused("同じ名前のファイルがあるため、出力していません"))
    fs.rmSync(target)
  }
  assert.deepEqual(rowsOf(desk.store.path), before)
  assert.equal(fs.readFileSync(file, "utf8"), "keep")
  assert.ok(!fs.existsSync(path.join(desk.folder, "missing")))
})

test("記録した後に保存できなければ、出力番号を返し、再取得で復旧できる", async (t) => {
  const failures: [string, (t: TestContext) => void][] = [
    [
      "空き容量",
      (t) =>
        t.mock.method(fs, "fsyncSync", () => {
          throw systemError("ENOSPC", "fsync")
        }),
    ],
    [
      "台帳",
      (t) =>
        t.mock.method(Store.prototype, "download", () => {
          throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" })
        }),
    ],
    [
      "想定外",
      (t) =>
        t.mock.method(Store.prototype, "download", () => {
          throw new TypeError("内部")
        }),
    ],
    // 確定の直前の確認と保存の間に、同じ名前のファイルができた。
    ["名前", (t) => t.mock.method(Store.prototype, "nextFilename", () => "free.dat")],
  ]
  for (const [label, fail] of failures) {
    await t.test(label, (t) => {
      const desk = new AgentDesk(t)
      const { id } = desk.approved(label)
      const target = { client_id: desk.client.id, transfer_date: DATE }
      const { preview_id } = desk.tools.previewZengin(target)
      const request = { ...target, preview_id, confirmed: true }
      const taken = path.join(desk.exports, `TEST-zengin-${DATE}-1.dat`)
      if (label === "名前") {
        fs.mkdirSync(desk.exports)
        fs.writeFileSync(taken, "other")
      }
      fail(t)
      const result = desk.tools.exportZengin(request)
      t.mock.restoreAll()

      assert.ok(!result.saved)
      assert.deepEqual([result.batch_id, result.path], [1, null])
      assert.deepEqual([result.count, result.total], [1, 1100])
      assert.match(result.message, /出力番号1として記録.*もう一度作成せず/)
      assert.doesNotMatch(result.message, /内部|locked|Error|ENOSPC/)
      assert.equal(desk.store.get(id).status, "exported")
      if (label === "名前") {
        assert.ok(result.message.endsWith(`保存していません。移動してください。${taken}`))
        assert.equal(fs.readFileSync(taken, "utf8"), "other")
        fs.rmSync(taken)
      }
      // 書きかけの隠しファイルも残らない。
      assert.deepEqual(fs.readdirSync(desk.exports), [])

      // もう一度確定しても増えず、記録した番号から同じファイルを保存できる。
      assert.throws(() => desk.tools.exportZengin(request), ValidationError)
      assert.equal(desk.store.history().length, 1)
      const saved = desk.tools.downloadZengin(result.batch_id)
      assert.deepEqual(fs.readFileSync(saved.path), desk.store.download(1)[1])
    })
  }
})

test("再取得は同じファイルを保存し、別の内容のファイルを上書きしない", (t) => {
  const desk = new AgentDesk(t)
  desk.export(desk.approved("A"))
  const [name, content] = desk.store.download(1)
  const before = rowsOf(desk.store.path)
  const target = path.join(desk.exports, name)
  const result = desk.tools.downloadZengin(1)
  assert.deepEqual(result, {
    batch_id: 1,
    client_id: desk.client.id,
    client_name: CLIENT,
    transfer_date: TRANSFER_DATE,
    count: 1,
    total: 1100,
    bytes: 480,
    path: target,
    created: true,
    demo: true,
  })
  assert.deepEqual(fs.readFileSync(target), content)
  assert.equal(mode(target), 0o600)
  assert.deepEqual(desk.tools.downloadZengin(1), { ...result, created: false })
  fs.rmSync(target)

  const victim = path.join(desk.folder, "victim")
  fs.writeFileSync(victim, content)
  for (const occupy of [
    () => fs.writeFileSync(target, "edited"),
    () => fs.symlinkSync(victim, target),
    () => fs.symlinkSync(path.join(desk.folder, "missing"), target),
    () => fs.mkdirSync(target),
  ]) {
    occupy()
    assert.throws(() => desk.tools.downloadZengin(1), refused("同じ名前の別のファイル"))
    assert.deepEqual(fs.readdirSync(desk.exports), [name])
    fs.rmSync(target, { recursive: true })
  }
  assert.deepEqual(fs.readFileSync(victim), content)
  assert.ok(!fs.existsSync(path.join(desk.folder, "missing")))

  for (const wrong of [true, "1", 1.5, 0, 2 ** 53, null, undefined]) {
    assert.throws(() => desk.tools.downloadZengin(wrong), refused("出力番号は1以上の整数"))
  }
  assert.throws(() => desk.tools.downloadZengin(99), notFound("出力番号99"))
  assert.deepEqual(rowsOf(desk.store.path), before)
})

test("保存のどこで強制終了しても、書きかけの全銀ファイルは見えない", async (t) => {
  const desk = new AgentDesk(t)
  desk.export(desk.approved("A"))
  const [name, content] = desk.store.download(1)
  /** 別のプロセスで再取得し、stop 番目のファイル操作の前、途中、後のどれかで強制終了する。 */
  const killed = async (stop: number) => {
    const folder = path.join(desk.folder, `saved-${stop}`)
    const args = ["--import", "tsx", WORKER, desk.store.path, folder, String(stop)]
    const worker = spawn(process.execPath, args, { stdio: "inherit" })
    const [, signal] = await once(worker, "exit")
    const left = fs.readdirSync(folder)
    for (const file of left) {
      assert.equal(mode(path.join(folder, file)), 0o600)
      if (file === name) assert.deepEqual(fs.readFileSync(path.join(folder, file)), content)
      else assert.match(file, /^\..*\.tmp(\.link)?$/)
    }
    // 残った隠しファイルに妨げられず、同じ場所に保存できる。
    const tools = new InvoiceTools(desk.store, { newline: "none" }, folder)
    assert.deepEqual(fs.readFileSync(tools.downloadZengin(1).path), content)
    return { signal, visible: left.includes(name) }
  }
  const results = await Promise.all(Array.from({ length: 16 }, (_, index) => killed(index + 1)))
  // 保存先を確かめる8か所と、書き込みの7か所。最後の回だけは、止まらずに終わる。
  assert.deepEqual(
    results.map(({ signal }) => signal),
    [...Array.from({ length: 15 }, () => "SIGKILL"), null]
  )
  assert.deepEqual(
    results.map(({ visible }) => visible),
    results.map((_, index) => index >= 12)
  )
})

test("出力履歴には、出力した時点の会社と請求書を残す", (t) => {
  const desk = new AgentDesk(t)
  desk.approved("OWN")
  desk.approved("OTHER", { recipient: OTHER })
  const own = desk.create()
  const other = desk.create(undefined, { client_id: desk.other.id })
  desk.store.updateClient(desk.client.id, {
    name: "見本ホールディングス",
    aliases: [],
    sender: SENDER,
    revision: 1,
  })
  const result = desk.tools.listExports()
  assert.deepEqual(
    result.exports.map(({ batch_id, client_name }) => [batch_id, client_name]),
    [
      [2, OTHER],
      [1, CLIENT],
    ]
  )
  assertPrivate(result)
  for (const created of [own, other]) {
    const { exports, count } = desk.tools.listExports(created.client_id)
    assert.equal(count, 1)
    assert.equal(exports[0]?.batch_id, created.batch_id)
    assert.equal(exports[0]?.filename, path.basename(created.path ?? ""))
    assert.deepEqual(
      exports[0]?.invoices.map(({ id }) => id),
      created.invoice_ids
    )
  }
  // 会社の記録がない以前の出力は、どの会社の履歴にも入れず、件数で知らせる。
  desk.exec("UPDATE batches SET client_id=NULL, client_name=NULL WHERE id=1")
  assert.deepEqual(desk.tools.listExports(desk.client.id), {
    exports: [],
    count: 0,
    unassigned_count: 1,
    demo: true,
  })
})

test("通常台帳では、指定したフォルダに実際の名前と改行で保存する", (t) => {
  const desk = new AgentDesk(t)
  desk.useNormalLedger("normal.sqlite3")
  const home = process.env.HOME
  process.env.HOME = desk.folder
  t.after(() => {
    process.env.HOME = home
  })
  const tools = new InvoiceTools(desk.store, { newline: "crlf" }, "~/given/folder")
  const result = desk.create(undefined, {}, tools)
  const target = path.join(desk.folder, "given/folder", `zengin-${DATE}-1.dat`)
  assert.deepEqual([result.path, result.demo], [target, false])
  const content = fs.readFileSync(target, "latin1")
  assert.equal(content.split("\r\n").length, 5)
  assert.deepEqual([result.bytes, content.length], [488, 488])
  assert.ok(!fs.existsSync(desk.exports))
})

test("利用者に向けた文だけを伝え、OSとSQLiteの文、パス、値を含めない", (t) => {
  const unavailable = {
    error: "データにアクセスできません。保存先と空き容量を確認してください。",
    code: "unavailable",
  }
  const locked = Object.assign(new Error("内部"), { code: "SQLITE_BUSY" })
  const cases: [unknown, object | undefined, string][] = [
    [new ValidationError("不備"), { error: "不備", code: "invalid" }, "ValidationError"],
    [new Conflict("変更"), { error: "変更", code: "conflict" }, "Conflict"],
    [new LookupError("なし"), { error: "なし", code: "not_found" }, "LookupError"],
    [systemError("ENOENT", "open"), unavailable, "Error"],
    [locked, unavailable, "Error"],
    // 問い合わせの内容と値を付けた例外に包まれて届く。
    [new Error("UPDATE 内部 params: 内部", { cause: locked }), unavailable, "Error < Error"],
    [new TypeError("内部"), undefined, "TypeError"],
    [new Error("内部", { cause: new TypeError("内部") }), undefined, "Error < TypeError"],
    ["内部", undefined, "string"],
    [undefined, undefined, "undefined"],
  ]
  for (const [error, problem, kind] of cases) {
    assert.deepEqual(describe(error), problem)
    assert.equal(errorKind(error), kind)
  }

  // 実際のSQLiteの例外でも、同じ文になる。
  const desk = new AgentDesk(t)
  fs.writeFileSync(desk.store.path, "not a database".repeat(100))
  assert.throws(
    () => desk.tools.listClients(),
    (error) => {
      assert.deepEqual(describe(error), unavailable)
      return true
    }
  )
})

test("参照だけの操作は、台帳を変えない", (t) => {
  const desk = new AgentDesk(t)
  desk.everyState()
  const before = [ledgerState(desk.store), rowsOf(desk.store.path)]
  desk.tools.listClients()
  desk.tools.listInvoice({ query: "A" })
  desk.tools.listExports()
  desk.tools.previewZengin({ client_id: desk.client.id, transfer_date: DATE })
  assert.deepEqual([ledgerState(desk.store), rowsOf(desk.store.path)], before)
})
