import assert from "node:assert/strict"
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { Conflict, LookupError, type Status } from "@invoice/schemas"
import { STATUS_LABELS, Store, type InvoiceDetail } from "../src/store"
import {
  AGAIN,
  CLIENT,
  csv,
  DEMO_CSV,
  Desk,
  digestOf,
  pdf,
  refused,
  REGISTERED_KANA,
  SENDER,
  sqlite,
  temporaryFolder,
  TRANSFER_DATE,
} from "./ledger-fixture"

const STATUSES = Object.keys(STATUS_LABELS) as Status[]

function sourceOf({ source_path }: InvoiceDetail): string {
  assert.ok(source_path)
  return source_path
}

test("検証用と通常の台帳は、互いのファイルとマスターを受け付けない", (t) => {
  const desk = new Desk(t)
  const normal = new Store(join(desk.folder, "normal.sqlite3"))
  assert.throws(() => new Store(normal.path, { demo: true }), refused("別々のファイル"))
  assert.throws(() => new Store(desk.store.path), refused("別々のファイル"))
  const company = normal.addClient({ name: CLIENT, aliases: [], sender: null })
  assert.throws(
    () => normal.importCustomers(company.id, DEMO_CSV),
    refused("仮マスターは検証用台帳")
  )
  assert.throws(
    () => desk.store.importCustomers(desk.client.id, csv([",0000,", ",0001,"])),
    refused("試験銀行のマスター")
  )

  desk.importMaster()
  desk.add("DEMO-01")
  assert.equal(desk.store.customers(desk.client.id).length, 3)
  assert.deepEqual(normal.customers(company.id), [])
  assert.deepEqual(normal.summaries(), [])
  assert.equal(desk.store.summaries()[0]?.filename, "DEMO-01.pdf")
})

test("通常台帳のマスターに試験銀行の口座が残っていても、支払いには進めない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const approved = desk.save(desk.add("APPROVED"))
  const draft = desk.save(desk.add("DRAFT"), { approve: false })
  const wide = desk.save(desk.add("WIDE", { bank_code: "００００" }), { approve: false })
  desk.exec("UPDATE ledger SET demo=0")
  desk.store = new Store(desk.store.path)
  for (const action of [
    () => desk.save(draft),
    () => desk.move(draft, "approved"),
    () => desk.save(wide),
    () => desk.preview([approved]),
  ]) {
    assert.throws(action, refused("試験銀行の情報は検証用台帳だけ"))
  }
})

test("マスターの影響を調べてから反映し、結果が変わった請求書だけを確認前に戻す", (t) => {
  const desk = new Desk(t)
  const { store, client } = desk
  const first = desk.add("DEMO-01")
  const second = desk.add("DEMO-02", {
    issuer: "合同会社かえで企画",
    branch_code: "002",
    account_number: "23456",
    account_holder_kana: "ﾄﾞ)ｶｴﾃﾞ ｷｶｸ",
  })
  const third = desk.add("DEMO-03", { account_holder_kana: "ｶ)ﾔﾏﾌﾞｷ" })

  const preview = store.importCustomers(client.id, DEMO_CSV)
  assert.deepEqual(preview, {
    version: 0,
    previous: 0,
    count: 3,
    matched: 2,
    alerts: 1,
    reset: 0,
  })
  assert.deepEqual(store.customers(client.id), [])
  assert.equal(store.get(first.id).match.status, "unknown")

  store.importCustomers(client.id, DEMO_CSV, preview.version)
  const [exact, variant, mismatch] = [first, second, third].map(({ id }) => store.get(id))
  assert.ok(exact && variant && mismatch)
  assert.deepEqual(
    [exact, variant, mismatch].map(({ match }) => match.status),
    ["matched", "normalized", "mismatch"]
  )
  assert.match(mismatch.match.message, /口座名義/)
  assert.throws(() => desk.save(mismatch), refused("口座名義"))
  const approved = desk.save(exact)

  const updated = csv([REGISTERED_KANA, "ｶ)ﾕｷﾜﾘ"])
  const update = store.importCustomers(client.id, updated)
  assert.deepEqual([update.matched, update.alerts, update.reset], [1, 2, 1])
  assert.equal(store.get(exact.id).status, "approved")
  store.importCustomers(client.id, updated, update.version)
  const revised = store.get(exact.id)
  assert.deepEqual([revised.status, revised.match.status], ["draft", "mismatch"])
  assert.ok(revised.revision > approved.revision)
  assert.equal(store.get(variant.id).revision, variant.revision)
  assert.throws(() => desk.save(approved), refused("変更されています", Conflict))
  assert.throws(
    () => store.importCustomers(client.id, DEMO_CSV, update.version),
    refused("プレビューをやり直")
  )
  assert.deepEqual(store.get(exact.id), revised)
})

test("変数の上限を超える件数のマスターも、1回で置き換える", (t) => {
  const desk = new Desk(t)
  const rows = Array.from({ length: 6000 }, (_, index) => {
    const number = String(index + 1).padStart(7, "0")
    return `C${number},株式会社見本${number},0000,001,1,${number},ｶ)ﾐﾎﾝ`
  })
  const large = Buffer.from([`${DEMO_CSV}`.split("\n")[0], ...rows].join("\n"))
  assert.equal(desk.importMaster(desk.client, large).count, 6000)
  assert.equal(desk.store.customers(desk.client.id).length, 6000)
  assert.equal(desk.importMaster().previous, 6000)
  assert.equal(desk.store.customers(desk.client.id).length, 3)
})

test("登録名義で出力し、読み取った値と出力時点の記録を残す", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const extracted = "カ）アオバ エイゾウ"
  const draft = desk.add("DEMO-01", { account_holder_kana: extracted })
  assert.deepEqual([draft.status, draft.match.status], ["draft", "normalized"])
  assert.equal(draft.data.account_holder_kana, "ｶ)ｱｵﾊﾞ ｴｲｿﾞｳ")
  assert.equal(draft.extracted.account_holder_kana, extracted)

  assert.throws(() => desk.commit([draft]), refused("要確認のため出力対象", Conflict))
  const approved = desk.save(draft)
  const preview = desk.preview([approved])
  assert.deepEqual(preview.transfers, [
    {
      issuer: "株式会社あおば映像",
      amount: 1100,
      account_holder_kana: REGISTERED_KANA,
      bank_code: "0000",
      branch_code: "001",
      account_number: "0012345",
      account_type: "1",
    },
  ])
  assert.equal(preview.reexport_count, 0)
  assert.ok(!("id" in preview))
  assert.deepEqual(desk.store.history(), [])
  assert.deepEqual(desk.store.get(draft.id), approved)

  const committed = desk.commit([approved])
  assert.ok(!("transfers" in committed))
  const exported = desk.store.get(draft.id)
  assert.deepEqual([exported.status, exported.batch_id], ["exported", committed.id])
  assert.equal(exported.transfer_date, TRANSFER_DATE)
  assert.deepEqual(exported.data, draft.data)
  assert.deepEqual(exported.extracted, draft.extracted)

  const reopened = new Store(desk.store.path, { demo: true })
  const [entry, ...others] = reopened.history()
  assert.ok(entry)
  assert.deepEqual(others, [])
  const filename = `TEST-zengin-${TRANSFER_DATE}-${committed.id}.dat`
  assert.deepEqual(
    { ...entry, created_at: "" },
    {
      id: committed.id,
      transfer_date: TRANSFER_DATE,
      count: 1,
      total: 1100,
      created_at: "",
      client_id: desk.client.id,
      client_name: CLIENT,
      filename,
      invoices: [
        {
          id: draft.id,
          issuer: "株式会社あおば映像",
          invoice_number: "DEMO-01",
          filename: "DEMO-01.pdf",
          amount: 1100,
        },
      ],
    }
  )
  assert.match(entry.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  const [name, content] = reopened.download(entry.id)
  assert.equal(name, filename)
  assert.ok(Buffer.isBuffer(content))
  assert.equal(content.length, 4 * 120)
  assert.equal(preview.bytes, content.length)
  assert.equal(
    new TextDecoder("shift_jis").decode(content.subarray(170, 200)).trimEnd(),
    REGISTERED_KANA
  )

  assert.throws(() => desk.commit([approved]), refused("変更されています", Conflict))
  assert.throws(() => desk.commit([exported]), refused("再出力", Conflict))
  for (const approve of [false, true]) {
    assert.throws(
      () => desk.save(exported, { approve }),
      refused("出力済みの請求書は変更できません", Conflict)
    )
  }
  assert.deepEqual(reopened.history(), [entry])
})

test("決めた順序の状態だけに移り、内容と出力の記録は変えない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  // 値は移動後にも出力の記録が残るか。書かれていない移動は受け付けない。
  const allowed = new Map([
    ["draft-approved", false],
    ["draft-paid", false],
    ["approved-draft", false],
    ["approved-paid", false],
    ["exported-draft", true],
    ["exported-approved", true],
    ["exported-paid", true],
    ["paid-draft", false],
    ["paid-approved", false],
  ])
  for (const previous of STATUSES) {
    for (const status of STATUSES) {
      const name = `${previous}-${status}`
      let invoice = desk.make(previous, name)
      // 状態だけを変える操作では、確認に必要な振込額を補わない。
      if (previous === "draft") invoice = desk.save(invoice, { approve: false })
      if (previous === "paid") {
        invoice = desk.move(desk.save(desk.move(invoice, "draft"), { approve: false }), "paid")
      }
      const exported = allowed.get(name)
      if (exported === undefined) {
        assert.throws(() => desk.move(invoice, status), refused(/./, Conflict), name)
        assert.deepEqual(desk.store.get(invoice.id), invoice)
        continue
      }
      const moved = desk.move(invoice, status)
      assert.equal(moved.status, status)
      assert.equal(moved.revision, invoice.revision + 1)
      assert.equal(moved.batch_id !== null, exported, name)
      for (const field of ["data", "extracted", "amount", "memo", "match", "batch_id"] as const) {
        assert.deepEqual(moved[field], invoice[field], `${name} ${field}`)
      }
      assert.throws(() => desk.move(invoice, status), refused("変更されています", Conflict))
    }
  }
  const { store } = desk
  for (const status of ["sent", "", null, [], { status: "paid" }, 1, "toString", undefined]) {
    assert.throws(() => store.changeStatus(1, { revision: 1, status }), refused("ステータス"))
  }
  for (const revision of [true, "1", 1.5, null]) {
    assert.throws(() => store.changeStatus(1, { revision, status: "paid" }), refused("ステータス"))
  }
  assert.throws(() => store.changeStatus(999, { revision: 1, status: "paid" }), LookupError)
})

test("支払い済みは、直前が出力済みのときだけ出力済みに戻せる", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const exported = desk.make("exported")
  const { batch_id } = exported
  const paid = desk.move(exported, "paid")
  assert.equal(paid.can_restore_exported, true)
  assert.equal(desk.store.summaries()[0]?.can_restore_exported, true)
  assert.deepEqual([paid.batch_id, paid.transfer_date], [batch_id, TRANSFER_DATE])
  assert.throws(
    () => desk.save(paid, { approve: false }),
    refused("支払い済みの請求書は変更できません", Conflict)
  )
  assert.throws(() => desk.preview([paid]), refused("支払い済みのため出力対象", Conflict))

  // 同じ原本を移動して紐付け直しても、支払いの記録と戻せる状態は変わらない。
  const moved = join(desk.folder, "移動後.pdf")
  renameSync(sourceOf(paid), moved)
  assert.equal(desk.store.linkExisting(moved, digestOf(pdf("EXPORTED"))), paid.id)
  const relinked = desk.store.get(paid.id)
  assert.deepEqual([relinked.source_path, relinked.filename], [moved, "移動後.pdf"])
  assert.equal(relinked.can_restore_exported, true)
  const restored = desk.move(relinked, "exported")
  assert.deepEqual([restored.status, restored.batch_id], ["exported", batch_id])
  assert.equal(restored.can_restore_exported, false)

  // 要確認を経由した支払い済みは、同じ出力の直後とはみなさない。
  const direct = desk.move(desk.move(restored, "draft"), "paid")
  assert.deepEqual([direct.batch_id, direct.can_restore_exported], [batch_id, false])
  assert.throws(() => desk.move(direct, "exported"), refused("全銀ファイルを作成", Conflict))
  assert.equal(desk.store.history().length, 1)
})

test("有効な原本がある請求書は、同じ内容の複製に差し替えない", (t) => {
  const desk = new Desk(t)
  const invoice = desk.add("LINK")
  const digest = digestOf(pdf("LINK"))
  const copy = join(desk.folder, "複製.pdf")
  writeFileSync(copy, pdf("LINK"))
  assert.equal(desk.store.linkExisting(copy, digest), invoice.id)
  assert.deepEqual(desk.store.get(invoice.id), invoice)
  assert.equal(desk.store.linkExisting(copy, digestOf(pdf("OTHER"))), null)
  rmSync(sourceOf(invoice))
  assert.throws(
    () => desk.store.linkExisting(join(desk.folder, "ない.pdf"), digest),
    refused("移動・削除")
  )
  assert.equal(desk.store.get(invoice.id).revision, invoice.revision)
  assert.equal(desk.store.linkExisting(copy, digest), invoice.id)
  assert.deepEqual(desk.store.registered([digest, digestOf(pdf("OTHER"))]), {
    [digest]: invoice.id,
  })
  assert.deepEqual(desk.store.registered([]), {})
})

test("確認済みにするどの操作も、最新のマスターと原本で確かめる", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const draft = desk.save(desk.make("draft"), { approve: false })
  const paid = desk.move(
    desk.save(desk.move(desk.make("paid"), "draft"), { approve: false }),
    "paid"
  )
  const invoices = [desk.make("exported"), paid, draft]
  desk.importMaster(desk.client, csv(["あおば映像", "あおば社"]))
  for (const { id, status } of invoices) {
    const current = desk.store.get(id)
    assert.equal(current.status, status)
    assert.throws(
      () => desk.move(current, "approved"),
      refused("請求元が顧客マスターと一致しません")
    )
    assert.deepEqual(desk.store.get(id), current)
  }
  desk.importMaster()
  for (const invoice of invoices) {
    const source = sourceOf(invoice)
    const raw = readFileSync(source)
    rmSync(source)
    assert.match(desk.store.get(invoice.id).source_error ?? "", /移動・削除/)
    assert.throws(() => desk.move(desk.store.get(invoice.id), "approved"), refused("移動・削除"))
    writeFileSync(source, Buffer.concat([raw, Buffer.from("x")]))
    assert.throws(
      () => desk.move(desk.store.get(invoice.id), "approved"),
      refused("内容が変わって")
    )
    writeFileSync(source, raw)
    const approved = desk.move(desk.store.get(invoice.id), "approved")
    assert.deepEqual([approved.status, approved.issues], ["approved", []])
  }
  assert.throws(() => desk.move(desk.add("INCOMPLETE"), "approved"), refused("振込金額"))
})

test("再出力は明示したときだけ行い、過去のファイルと内訳をすべて残す", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const first = desk.make("exported", "FIRST")
  const other = desk.make("approved", "OTHER")
  const [before] = desk.store.history()
  assert.ok(before)
  const original = desk.store.download(before.id)

  const preview = desk.preview([first, other])
  assert.deepEqual([preview.count, preview.total, preview.reexport_count], [2, 2200, 1])
  for (const allowed of [{}, { allow_reexport: false }]) {
    assert.throws(
      () => desk.commit([first, other], allowed),
      refused("1件あります。再出力", Conflict)
    )
  }
  assert.deepEqual(desk.store.history(), [before])
  assert.deepEqual(desk.store.get(other.id), other)

  // 要確認に戻して直した後も、出力したことのある請求書として扱う。
  const edited = desk.save(desk.move(first, "draft"), { invoice_number: "REVISED" })
  assert.deepEqual([edited.status, edited.batch_id], ["approved", before.id])
  assert.equal(desk.preview([edited]).reexport_count, 1)
  assert.throws(() => desk.commit([edited]), refused("再出力", Conflict))
  assert.equal(desk.store.nextFilename("2027-01-04"), "TEST-zengin-2027-01-04-2.dat")
  const second = desk.commit([other, edited], { ...AGAIN, transfer_date: "2027-01-04" })
  const latest = desk.store.get(first.id)
  assert.deepEqual(
    [latest.status, latest.batch_id, latest.transfer_date],
    ["exported", second.id, "2027-01-04"]
  )
  assert.throws(() => desk.commit([other, edited], AGAIN), refused("変更されています", Conflict))

  const third = desk.commit([latest], AGAIN)
  const history = desk.store.history()
  assert.deepEqual(
    history.map(({ id }) => id),
    [third.id, second.id, 1]
  )
  assert.deepEqual(history.at(-1), before)
  assert.deepEqual(desk.store.download(before.id), original)
  const member = {
    id: first.id,
    issuer: "株式会社あおば映像",
    filename: "FIRST.pdf",
    amount: 1100,
  }
  assert.deepEqual(history[0]?.invoices, [{ ...member, invoice_number: "REVISED" }])
  assert.deepEqual(before.invoices, [{ ...member, invoice_number: "FIRST" }])
  // 記録とファイルの並びは、指定した順で一致する。
  assert.deepEqual(
    history[1]?.invoices.map(({ id }) => id),
    [other.id, first.id]
  )
})

test("登録内容が変わった請求書の再出力は、照合をやり直すまで断る", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const exported = desk.make("exported")
  // 照合できる範囲の変更でも、確認した登録内容とは異なる。
  desk.importMaster(desk.client, csv(["DEMO-001", "DEMO-901"]))
  assert.deepEqual(desk.store.get(exported.id), exported)
  assert.throws(() => desk.commit([exported], AGAIN), refused("要確認に戻して照合", Conflict))
  const approved = desk.move(exported, "approved")
  assert.equal(approved.match.customer?.customer_id, "DEMO-901")
  assert.equal(desk.export(approved, AGAIN).status, "exported")
  assert.equal(desk.store.history().length, 2)
})

test("ほかの請求書がどの状態でも、同じ支払いは断る", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  for (const status of ["approved", "exported", "paid"] as const) {
    const other = desk.make(status, `SAME-${status}`)
    const message = `発行日が同じ${STATUS_LABELS[status]}の請求書（#${other.id}）`
    // 前後の空白だけが違う番号も、同じ支払いとして扱う。
    for (const number of [`SAME-${status}`, ` SAME-${status} `]) {
      const scan = desk.add(number, { scan: `scan-${number}` })
      assert.throws(() => desk.save(scan), refused(message))
      assert.deepEqual(desk.store.get(scan.id), scan)
    }
  }
  // 出力した後に番号を直しても、出力した時点の番号では支払えない。
  const exported = desk.make("exported", "PRIOR")
  desk.save(desk.move(exported, "draft"), { approve: false, invoice_number: "NEW" })
  assert.throws(
    () => desk.save(desk.add("PRIOR", { scan: "prior-scan" })),
    refused(`出力履歴のある請求書（#${exported.id}）`)
  )
  assert.throws(
    () => desk.save(desk.add(" PRIOR ", { scan: "space-scan" })),
    refused(`#${exported.id}`)
  )
  // 要確認どうしや、番号のない請求書は止めない。
  assert.equal(desk.save(desk.add("NEW", { scan: "new-scan" })).status, "approved")
  for (const scan of ["none-1", "none-2"]) {
    const blank = desk.add("", { scan, invoice_number: null })
    assert.equal(desk.save(blank).status, "approved")
  }
})

test("マスターが同じとみなす表記の違いでは、同じ支払いを見逃さない", (t) => {
  // AIの読取では、同じ請求元の表記が読み取りごとに変わる。どの表記も照合は成功する。
  const desk = new Desk(t)
  desk.importMaster(desk.client, csv(["あおば映像", "サンプル"]))
  const name = "株式会社サンプル"
  const variants = ["㈱サンプル", "株式会社 サンプル", "（株）サンプル", "(株)　ｻﾝﾌﾟﾙ"]
  const pairs = [
    [name, name],
    ...variants.map((variant) => [name, variant]),
    ...variants.map((variant) => [variant, name]),
  ]
  for (const [index, [first, second]] of pairs.entries()) {
    const number = `PAIR-${index}`
    const other = desk.save(desk.add(number, { issuer: first }))
    const scan = desk.add(number, { scan: `${number}-scan`, issuer: second })
    assert.ok(["matched", "normalized"].includes(scan.match.status), second)
    assert.throws(() => desk.save(scan), refused(`確認済みの請求書（#${other.id}）`))
    // 出力した請求書を要確認に戻すと、出力の記録だけが残る。
    desk.move(desk.export(other), "draft")
    assert.throws(
      () => desk.save(desk.store.get(scan.id)),
      refused(`出力履歴のある請求書（#${other.id}）`)
    )
  }
})

test("照合を通していない支払いや、以前に確認済みになった重複も、表記の違いで見逃さない", (t) => {
  const desk = new Desk(t)
  desk.importMaster(desk.client, csv(["あおば映像", "サンプル"]))
  // 支払い済みは照合を通さずに記録できるため、改行や離れた濁点も残っている。
  const paid = desk.move(desk.add("PAID", { issuer: "株式会社\nｻ ﾝ ﾌ ﾟ ﾙ" }), "paid")
  assert.throws(
    () => desk.save(desk.add("PAID", { scan: "paid-scan", issuer: "株式会社サンプル" })),
    refused(`支払い済みの請求書（#${paid.id}）`)
  )

  // 表記の違いを見逃していた版で両方が確認済みになっていても、全銀ファイルは作らない。
  const first = desk.save(desk.add("BOTH", { issuer: "株式会社サンプル" }))
  const second = desk.save(desk.add("BOTH", { scan: "both-scan", issuer: "㈱サンプル" }), {
    approve: false,
  })
  desk.exec(`UPDATE invoices SET status='approved' WHERE id=${second.id}`)
  for (const selected of [[first], [second], [first, second]]) {
    assert.throws(() => desk.commit(selected), refused("発行日が同じ確認済みの請求書"))
  }
  assert.deepEqual(desk.store.history(), [])
})

test("別の請求元、別の番号と発行日、同じ請求書の出し直しは重複にしない", (t) => {
  const desk = new Desk(t)
  desk.importMaster(
    desk.client,
    csv(["株式会社あおば映像", "株式会社サンプル"], ["合同会社かえで企画", "サンプル株式会社"])
  )
  const account = {
    branch_code: "002",
    account_number: "23456",
    account_holder_kana: "ﾄﾞ)ｶｴﾃﾞｷｶｸ",
  }
  const past = desk.save(desk.add("SAME", { scan: "past", issuer: "サンプル㈱", ...account }))
  desk.move(desk.export(past), "draft")
  for (const issuer of [
    "サンプル株式会社",
    "有限会社サンプル",
    "㈲サンプル",
    "合同会社サンプル",
    "サンプル",
    "株式会社サンプル商事",
    "株式会社サンフル",
  ]) {
    desk.move(desk.add("SAME", { scan: issuer, issuer }), "paid")
  }
  for (const [number, issued_on] of [
    ["SAME-2", "2026-12-01"],
    ["SAME", "2026-12-02"],
  ] as const) {
    const scan = `${number}-${issued_on}`
    desk.move(desk.add(number, { scan, issuer: "株式会社サンプル", issued_on }), "paid")
  }
  const invoice = desk.export(desk.save(desk.add("SAME", { issuer: "㈱サンプル" })))
  // 番号と日付が同じ別会社の請求書が先にあっても、同じ請求元の重複は見つける。
  assert.throws(
    () => desk.save(desk.add("SAME", { scan: "scan", issuer: "（株）サンプル" })),
    refused(`出力済みの請求書（#${invoice.id}）`)
  )
  // 表記を直した同じ請求書の再出力は、過去の自分の出力とは重複にしない。
  const fixed = desk.save(desk.move(invoice, "draft"), { issuer: "株式会社サンプル" })
  assert.equal(desk.export(fixed, AGAIN).status, "exported")
})

test("古い画面からの保存と、同じ請求書の重複指定を断る", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const { id } = desk.add("DEMO-01")
  desk.exec("UPDATE invoices SET updated_at='2026-01-01 00:00:00'")
  const original = desk.store.get(id)
  const approved = desk.save(original)
  assert.equal(approved.revision, original.revision + 1)
  assert.ok(approved.updated_at > original.updated_at)
  assert.throws(
    () => desk.save(original, { approve: false }),
    refused("変更されています", Conflict)
  )
  const { data, amount, memo, revision } = original
  assert.throws(
    () => desk.store.previewReview(original.id, { data, amount, memo, revision }),
    refused("変更されています", Conflict)
  )
  assert.deepEqual(desk.store.get(original.id), approved)
  assert.throws(() => desk.commit([approved, approved]), refused("複数回"))
  assert.deepEqual(desk.store.history(), [])
  assert.deepEqual(desk.store.get(original.id), approved)
})

test("確認と出力には原本が要り、プレビューの後に差し替わっても出力しない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const invoice = desk.add("ORIGINAL")
  const path = sourceOf(invoice)
  const raw = readFileSync(path)
  rmSync(path)
  assert.throws(() => desk.save(invoice), refused("移動・削除"))
  writeFileSync(path, raw)
  const approved = desk.save(invoice)
  assert.equal(desk.preview([approved]).count, 1)
  writeFileSync(path, Buffer.concat([raw, Buffer.from("different")]))
  assert.throws(
    () => desk.commit([approved]),
    refused(new RegExp(`^請求書 #${invoice.id}　.*内容が変わって`))
  )
  assert.deepEqual(desk.store.history(), [])
  assert.equal(desk.store.get(invoice.id).status, "approved")
})

test("登録の途中で差し替わった原本と、2回目の登録は受け付けない", (t) => {
  const desk = new Desk(t)
  const invoice = desk.add("ONCE")
  const path = sourceOf(invoice)
  const digest = digestOf(pdf("ONCE"))
  const add = (file: string, hash: string, pages = 1, data: unknown = invoice.data) =>
    desk.store.add(file, hash, pages, data, desk.schema, "手入力")
  assert.deepEqual(add(path, digest), [invoice.id, false])
  assert.throws(() => add(path, digestOf(pdf("OTHER"))), refused("内容が変わって"))
  assert.throws(() => add(path, digest, 0), refused("原本のページがありません"))
  assert.throws(() => add(path, digest, 1, { ...invoice.data, total: "千円" }), refused("total"))
  assert.equal(desk.store.summaries().length, 1)
})

test("AIの追加の読み取りは、どの状態の請求書も変えない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  for (const status of STATUSES) {
    const invoice = desk.make(status)
    const history = desk.store.history()
    const read = { ...invoice.data, total: 9, recipient: null }
    desk.store.recordReading(invoice.id, "別の読取", { ...read, total: 8 })
    desk.store.recordReading(invoice.id, "別の読取", read)
    const { readings, reading_matches, ...after } = desk.store.get(invoice.id)
    assert.deepEqual(readings, { 別の読取: read })
    assert.equal(reading_matches["別の読取"]?.status, "missing")
    const { readings: none, reading_matches: noMatches, ...before } = invoice
    assert.deepEqual([none, noMatches], [{}, {}])
    assert.deepEqual(after, before)
    assert.deepEqual(desk.store.history(), history)
  }
  assert.throws(() => desk.store.recordReading(1, "不正", { total: "bad" }), refused("スキーマ"))
  assert.throws(() => desk.store.recordReading(999, "不明", {}), LookupError)
})

test("出力の記録がない出力済みは、台帳の制約でも保存できない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const approved = desk.make("approved")
  sqlite(desk.store.path, (db) => {
    db.exec("BEGIN IMMEDIATE")
    db.prepare(
      "INSERT INTO batches (transfer_date, count, total, content) VALUES (?,1,1100,?)"
    ).run(TRANSFER_DATE, Buffer.alloc(0))
    assert.throws(
      () => db.exec("UPDATE invoices SET status='exported', batch_id=1"),
      /FOREIGN KEY constraint failed/
    )
    db.exec("ROLLBACK")
  })
  assert.deepEqual(desk.store.get(approved.id), approved)
  assert.deepEqual(desk.store.history(), [])
})

test("出力の途中で失敗したら、ファイルも履歴も状態も残さない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const invoices = [desk.make("approved", "ONE"), desk.make("approved", "TWO")]
  desk.exec(`
    CREATE TRIGGER broken BEFORE UPDATE OF status ON invoices WHEN NEW.id=${invoices[1]?.id}
    BEGIN SELECT RAISE(ABORT, '書き込みの失敗'); END
  `)
  assert.throws(() => desk.commit(invoices), /書き込みの失敗/)
  assert.deepEqual(desk.store.history(), [])
  assert.deepEqual(
    invoices.map(({ id }) => desk.store.get(id)),
    invoices
  )
  desk.exec("DROP TRIGGER broken")
  assert.equal(desk.commit(invoices).id, 1)
})

test("依頼人と出力の指定は、台帳の設定と形式を確かめる", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const approved = desk.make("approved")
  const { client_code, ...partial } = SENDER
  for (const sender of [
    { ...SENDER, name_kana: "ﾍﾞﾂ" },
    partial,
    {},
    null,
    { ...SENDER, extra: "1" },
  ]) {
    assert.throws(() => desk.commit([approved], { sender }), refused("設定と異なり"))
  }
  // 項目の順序の違いは、依頼人の違いとみなさない。
  assert.equal(desk.preview([approved], { sender: { ...partial, client_code } }).count, 1)
  for (const items of [undefined, null, [], {}, "1"]) {
    assert.throws(() => desk.commit([], { items }), refused("請求書を選択"))
  }
  const { id, revision } = approved
  for (const item of [
    null,
    1,
    {},
    { id },
    { id: true, revision },
    { id, revision: "1" },
    { id: 2 ** 63, revision },
  ]) {
    assert.throws(() => desk.commit([], { items: [item] }), refused("情報が不足"))
  }
  assert.throws(() => desk.commit([], { items: [{ id: 999, revision }] }), LookupError)
  for (const transfer_date of ["", "2026-02-30", "2026/12/31", null, 20261231]) {
    assert.throws(() => desk.commit([approved], { transfer_date }), refused("振込日"))
  }
  assert.throws(() => desk.commit([approved], { newline: "lf" }), refused("改行形式"))
  assert.equal(desk.preview([approved], { newline: "crlf" }).bytes, 4 * 122)
  assert.deepEqual(desk.store.history(), [])
})

test("確認内容の型と範囲を確かめ、断った入力は何も変えない", (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const invoice = desk.add("CHECK")
  const { data, revision } = invoice
  const input = { data, amount: 1100, memo: "", revision, approve: false }
  const attempts: [object, string][] = [
    ...[null, "1", 1.5, true, 2 ** 60].map((value): [object, string] => [
      { revision: value },
      "更新情報",
    ]),
    ...["1100", 0, -1, 1.5, 10_000_000_000, undefined, NaN].map((amount): [object, string] => [
      { amount },
      "振込額には",
    ]),
    ...[null, 1, "あ".repeat(2001), "\ud800"].map((memo): [object, string] => [{ memo }, "メモは"]),
  ]
  for (const [change, message] of attempts) {
    assert.throws(() => desk.store.save(invoice.id, { ...input, ...change }), refused(message))
    assert.throws(
      () => desk.store.previewReview(invoice.id, { ...input, ...change }),
      refused(message)
    )
  }
  for (const approve of [null, "true", 1, undefined]) {
    assert.throws(() => desk.store.save(invoice.id, { ...input, approve }), refused("確認状態"))
  }
  for (const wrong of [null, [], "{}", { ...data, total: "千円" }, { ...data, 未知: 1 }]) {
    assert.throws(() => desk.store.save(invoice.id, { ...input, data: wrong }), refused(/./))
  }
  assert.throws(() => desk.store.save(999, input), LookupError)
  assert.throws(() => desk.store.get(NaN), refused("数値または"))
  assert.deepEqual(desk.store.get(invoice.id), invoice)

  // 絵文字や補助漢字も1文字と数える。
  const memo = "𠮷".repeat(2000)
  const saved = desk.store.save(invoice.id, { ...input, amount: 1000, memo })
  assert.deepEqual([saved.memo, saved.difference, saved.issues], [memo, -100, []])
})

test("ページは原本から描画し、範囲外の番号と開けない原本を区別する", async (t) => {
  const desk = new Desk(t)
  const invoice = desk.add("PAGE")
  const png = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
  const [page, ...others] = await desk.store.renderPages(invoice.id)
  assert.ok(page)
  assert.deepEqual(others, [])
  assert.deepEqual(page.subarray(0, 8), png)
  assert.deepEqual(await desk.store.page(invoice.id, 1), page)
  for (const number of [0, 2, NaN]) {
    await assert.rejects(desk.store.page(invoice.id, number), LookupError)
  }
  await assert.rejects(desk.store.page(999, 1), LookupError)
  rmSync(sourceOf(invoice))
  await assert.rejects(desk.store.page(invoice.id, 1), refused("移動・削除"))
})

test("原本フォルダは台帳ごとに実際の場所を記憶する", (t) => {
  const desk = new Desk(t)
  assert.equal(desk.store.sourceDir(), "")
  assert.equal(desk.store.setSourceDir(`${desk.folder}/`), desk.folder)
  assert.equal(new Store(desk.store.path, { demo: true }).sourceDir(), desk.folder)
  for (const value of ["", "相対", join(desk.folder, "ない"), null, 1]) {
    assert.throws(() => desk.store.setSourceDir(value), refused("フォルダ"))
  }
  assert.equal(desk.store.sourceDir(), desk.folder)
})

test("新しい台帳は本人だけが読め、閉じた後の操作は受け付けない", (t) => {
  const path = join(temporaryFolder(t), "新規", "台帳.sqlite3")
  const store = new Store(path)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(statSync(join(path, "..")).mode & 0o777, 0o700)
  assert.deepEqual([store.demo, store.path], [false, path])
  assert.deepEqual([store.clients(), store.summaries(), store.history()], [[], [], []])
  assert.throws(() => store.download(1), LookupError)
  assert.throws(() => store.customers(1), LookupError)
  assert.equal(store.nextFilename(TRANSFER_DATE), `zengin-${TRANSFER_DATE}-1.dat`)
  store.close()
  assert.throws(() => store.clients(), /閉じられています/)
})
