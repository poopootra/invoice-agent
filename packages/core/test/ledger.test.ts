/** 請求先を持たない以前の台帳を、記録を失わず、会社を取り違えずに移行する。 */
import assert from "node:assert/strict"
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { Connection, TABLES } from "@invoice/db"
import { Conflict, type Sender } from "@invoice/schemas"
import { Store } from "../src/store"
import {
  AGAIN,
  CLIENT,
  Desk,
  downgrade,
  refused,
  rowsOf,
  SENDER,
  sqlite,
  TRANSFER_DATE,
  type Row,
} from "./ledger-fixture"

const OTHER_CLIENT = "株式会社テスト港南"
const PAGE = Buffer.from("\x89PNG legacy", "latin1")

/** 以前の台帳は宛名を照合していなかったため、確認後の宛名も自由に置き換える。 */
function rename(desk: Desk, id: number, recipient: string | null): void {
  sqlite(desk.store.path, (db) =>
    db
      .prepare("UPDATE invoices SET data_json=json_set(data_json,'$.recipient',?) WHERE id=?")
      .run(recipient, id)
  )
}

function open(path: string, sender: Sender | null = null) {
  const store = new Store(path, { demo: true, sender })
  assert.deepEqual(
    sqlite(path, (db) => db.prepare("PRAGMA foreign_key_check").all()),
    []
  )
  return { store, after: rowsOf(path) }
}

/** 以前からある列の値が、どの行でも変わっていない。 */
function assertKept(before: Row[] = [], after: Row[] = []): void {
  assert.deepEqual(
    after.map((row, index) =>
      Object.fromEntries(Object.keys(before[index] ?? {}).map((column) => [column, row[column]]))
    ),
    before.map((row) => ({ ...row }))
  )
}

function structure(path: string) {
  return sqlite(path, (db) => {
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map(({ name }) => String(name))
    assert.deepEqual(names, Object.keys(TABLES).sort())
    return names.flatMap((name) =>
      ["table_info", "foreign_key_list", "index_list"].map((pragma) => {
        const rows = db.prepare(`PRAGMA ${pragma}(${name})`).all()
        // 列の追加順と外部キーの番号は、移行の手順で変わる。
        const shape = rows.map((row) => JSON.stringify({ ...row, id: null, cid: null }))
        return [name, pragma, shape.sort()]
      })
    )
  })
}

test("1社だけの台帳は、すべての記録を引き継いで業務を続けられる", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const exported = desk.export(desk.save(desk.add("EXPORTED", { recipient: "㈱見本商事" })))
  const both = ["SECOND", "THIRD"].map((number) => desk.save(desk.add(number)))
  desk.commit(both.toReversed())
  const approved = desk.save(desk.add("APPROVED", { recipient: `${CLIENT}　御中` }))
  const mismatch = desk.add("MISMATCH", { account_holder_kana: "ｶ)ﾍﾞﾂ" })
  desk.store.recordReading(exported.id, "旧読取", { ...exported.data, total: 5 })
  desk.store.setSourceDir(desk.folder)
  const source = [exported, ...both, approved, mismatch].map(({ id }) => desk.store.get(id))
  const files = desk.store.history().map(({ id }) => desk.store.download(id))
  const { path, before } = downgrade(desk)

  const { store, after } = open(path, SENDER)
  const client = { id: 1, name: CLIENT, aliases: [], sender: SENDER, revision: 1 }
  assert.deepEqual(store.clients(), [client])
  for (const table of ["customers", "batches", "invoices", "readings"]) {
    assertKept(before[table], after[table])
  }
  assert.ok(after.invoices?.every((row) => row.client_id === 1))
  assert.ok(after.batches?.every((row) => row.client_name === CLIENT))
  assert.ok(!("legacy_customers" in after))
  assert.equal(store.sourceDir(), desk.folder)
  assert.deepEqual(
    source.map(({ id }) => store.get(id)),
    source
  )
  assert.deepEqual(
    store.history().map(({ id }) => store.download(id)),
    files
  )
  assert.deepEqual(
    store.history().map((entry) => entry.invoices.map((invoice) => invoice.invoice_number)),
    [["THIRD", "SECOND"], ["EXPORTED"]]
  )

  // 移行した確認済み・出力済みは、そのまま出力できる。
  desk.store = store
  const result = desk.commit([approved, exported], { client, ...AGAIN })
  assert.deepEqual([result.count, result.reexport_count], [2, 1])
  assert.deepEqual(
    store.history().map((entry) => entry.client_name),
    [CLIENT, CLIENT, CLIENT]
  )
  assert.deepEqual(store.download(1), files[1])
})

test("宛名が空欄の請求書を、ほかに会社がなくてもその会社のものとみなさない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const named = desk.save(desk.add("NAMED"))
  const approved = desk.save(desk.add("BLANK"))
  const exported = desk.save(desk.add("SENT"))
  desk.commit([desk.save(desk.add("SENT-NAMED")), exported])
  rename(desk, approved.id, null)
  rename(desk, exported.id, "御中")
  const { path, before } = downgrade(desk)
  const { store, after } = open(path, SENDER)
  assert.deepEqual(
    store.clients().map(({ name }) => name),
    [CLIENT]
  )
  assert.deepEqual(store.get(named.id), named)

  const returned = store.get(approved.id)
  assert.deepEqual([returned.status, returned.client_id], ["draft", null])
  assert.equal(returned.revision, approved.revision + 1)
  assert.equal(returned.match.status, "missing")
  assert.match(returned.issues[0] ?? "", /請求先が空欄/)
  const sent = store.get(exported.id)
  assert.deepEqual([sent.status, sent.client_id], ["exported", null])
  assert.deepEqual([sent.match.status, sent.fields], ["matched", ["recipient"]])
  // 1件でも会社の分からない請求書を含む出力は、会社を推測しない。
  const [entry] = store.history()
  assert.deepEqual([entry?.client_id, entry?.client_name], [null, null])
  assert.equal(entry?.invoices.length, 2)
  assertKept(before.batches, after.batches)
})

test("複数の会社が混ざる台帳では、共通だった設定をどの会社にも引き継がない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const first = desk.export(desk.save(desk.add("ONE")))
  const second = desk.save(desk.add("TWO"))
  rename(desk, second.id, OTHER_CLIENT)
  const { path, before } = downgrade(desk)
  const { store, after } = open(path, SENDER)
  assert.deepEqual([store.clients(), after.customers], [[], []])
  assertKept(before.customers, after.legacy_customers)
  assertKept(before.batches, after.batches)
  const kept = store.get(first.id)
  assert.deepEqual([kept.status, kept.client_id], ["exported", null])
  assert.deepEqual([kept.revision, kept.match], [first.revision, first.match])
  const reset = store.get(second.id)
  assert.deepEqual([reset.status, reset.match.status], ["draft", "unknown"])
  assert.match(reset.issues[0] ?? "", /請求先が未登録/)
  assert.deepEqual(reset.data, { ...second.data, recipient: OTHER_CLIENT })

  // 会社を登録すると、状態と履歴を変えずに割り当てる。旧マスターは使わない。
  desk.store = store
  desk.client = store.addClient({ name: CLIENT, aliases: [], sender: SENDER })
  const assigned = store.get(first.id)
  assert.deepEqual([assigned.status, assigned.client_name], ["exported", CLIENT])
  assert.deepEqual(assigned.match, first.match)
  assert.equal(store.history()[0]?.client_id, null)
  assert.throws(() => desk.commit([assigned], AGAIN), refused("登録情報が更新", Conflict))
  desk.importMaster()
  desk.commit([assigned], AGAIN)
  assert.deepEqual(
    store.history().map((entry) => entry.client_name),
    [CLIENT, null]
  )
})

test("会社の分からない以前の出力は、同じ会社の可能性がある間だけ重複として止める", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const sent = desk.export(desk.save(desk.add("SAME")))
  rename(desk, sent.id, OTHER_CLIENT)
  rename(desk, desk.add("OTHER").id, "有限会社テスト山手")
  desk.store = open(downgrade(desk).path).store
  desk.client = desk.store.addClient({ name: CLIENT, aliases: [], sender: SENDER })
  desk.importMaster()
  const scan = desk.add("SAME", { scan: "scan" })
  assert.throws(() => desk.save(scan), refused(`#${sent.id}、請求先は未分類`))
  const owner = desk.store.addClient({ name: OTHER_CLIENT, aliases: [], sender: SENDER })
  assert.equal(desk.save(scan).status, "approved")
  desk.importMaster(owner)
  const again = desk.add("SAME", { scan: "again", recipient: OTHER_CLIENT })
  assert.throws(() => desk.save(again), refused("出力済みの請求書"))
})

test("最も古い台帳は、原本を紐付けるまでページの画像を残す", async (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const invoice = desk.save(desk.add("OLDEST"))
  const original = invoice.source_path
  assert.ok(original)
  const { path, before } = downgrade(desk, PAGE)
  const [old] = before.invoices ?? []
  assert.ok(old && !("source_path" in old))
  const { store, after } = open(path, SENDER)
  assert.deepEqual(after.pages, before.pages)
  assert.deepEqual(await store.page(invoice.id, 1), PAGE)
  const current = store.get(invoice.id)
  assert.deepEqual([current.status, current.source_path], ["approved", null])
  assert.equal(store.sourceDir(), "")
  desk.store = store
  assert.throws(() => desk.commit([current]), refused("旧形式の請求書"))
  await assert.rejects(store.renderPages(invoice.id), refused("旧形式の請求書"))
  assert.equal(store.linkExisting(original, String(old.digest)), invoice.id)
  assert.deepEqual(rowsOf(path).pages, [])
  assert.equal(desk.export(store.get(invoice.id)).status, "exported")
})

test("不備のある依頼人は引き継がず、設定画面での登録に任せる", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  desk.save(desk.add("ONE"))
  const { path } = downgrade(desk)
  const original = readFileSync(path)
  for (const sender of [null, { ...SENDER, client_code: "" }, { ...SENDER, bank_code: "0001" }]) {
    writeFileSync(path, original)
    const { store } = open(path, sender)
    assert.deepEqual(
      store.clients().map((client) => client.sender),
      [null]
    )
    assert.equal(store.customers(1).length, 3)
  }
})

test("宛名のある請求書がない台帳では、会社を登録しない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  for (const kept of [3, 0]) {
    if (!kept) desk.exec("DELETE FROM customers")
    const { store, after } = open(downgrade(desk).path, SENDER)
    assert.deepEqual([store.clients(), store.summaries()], [[], []])
    assert.equal(after.legacy_customers?.length ?? 0, kept)
  }
})

test("移行を断った台帳には、1バイトも書き込まない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  desk.save(desk.add("ONE"))
  const { path } = downgrade(desk)
  const original = readFileSync(path)
  assert.throws(() => new Store(path), refused("別々のファイル"))
  assert.deepEqual(readFileSync(path), original)

  sqlite(path, (db) =>
    db.exec("PRAGMA foreign_keys=OFF; INSERT INTO readings VALUES (99,'不明','{}')")
  )
  const broken = readFileSync(path)
  assert.throws(
    () => new Store(path, { demo: true, sender: SENDER }),
    refused("台帳は変更していません")
  )
  assert.deepEqual(readFileSync(path), broken)
})

test("移行した台帳は、新しく作った台帳と同じ構造になる", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const exported = desk.export(desk.save(desk.add("ONE")))
  for (const page of [undefined, PAGE]) {
    const { store } = open(downgrade(desk, page).path, SENDER)
    assert.deepEqual(structure(store.path), structure(desk.store.path))
    assert.equal(store.get(exported.id).transfer_date, TRANSFER_DATE)
  }
})

test("現在の形式の台帳は、書き込み中のプロセスを待たず、内容を変えずに開く", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const { path } = desk.store
  const before = readFileSync(path)
  new Connection(path, true).write(() => {
    assert.deepEqual(new Store(path, { demo: true, sender: SENDER }).clients(), [desk.client])
  })
  assert.deepEqual(readFileSync(path), before)
})

test("開いている間に通常と検証用の台帳が入れ替わったら、読み書きのどちらも断る", (t) => {
  const desk = new Desk(t)
  const normal = new Store(join(desk.folder, "normal.sqlite3"))
  const company = { name: OTHER_CLIENT, aliases: [], sender: null }
  normal.addClient(company)
  const backups = [desk.store, normal].map(({ path }) => {
    const backup = `${path}.backup`
    copyFileSync(path, backup)
    return backup
  })
  for (const [index, store] of [desk.store, normal].entries()) {
    const clients = store.clients()
    const [own, other] = index ? backups.toReversed() : backups
    assert.ok(own && other)
    copyFileSync(other, store.path)
    for (const action of [
      () => store.clients(),
      () => store.summaries(),
      () => store.get(1),
      () => store.addClient({ ...company, name: "株式会社新規" }),
      () => store.setSourceDir(desk.folder),
      () => store.changeStatus(1, { revision: 1, status: "paid" }),
    ]) {
      assert.throws(action, refused("入れ替わっています"))
    }
    assert.deepEqual(readFileSync(store.path), readFileSync(other))

    // 正しい控えに戻せば、開き直さなくても続けられる。
    copyFileSync(own, store.path)
    assert.deepEqual(store.clients(), clients)
    // 消えた台帳を、空の台帳として作り直さない。
    rmSync(store.path)
    assert.throws(() => store.clients())
    assert.throws(() => readFileSync(store.path), { code: "ENOENT" })
  }
})
