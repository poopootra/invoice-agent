/** 複数の会社の支払いを、宛名の割り当て・マスター・依頼人・履歴のすべてで分ける。 */
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { Conflict, LookupError, type Client } from "@invoice/schemas"
import { checkClient, companyKey } from "../src/clients"
import type { InvoiceDetail } from "../src/store"
import { AGAIN, CLIENT, csv, Desk, refused, SENDER, type AddOptions } from "./ledger-fixture"

const OTHER = "株式会社テスト港南"
const OTHER_SENDER = { ...SENDER, client_code: "1111111111", name_kana: "ｶ)ﾃｽﾄｺｳﾅﾝ" }
const OTHER_ACCOUNT = { branch_code: "009", account_number: "0099999" }

/** 同じ請求元でも、会社ごとに支払う口座が異なる2社。 */
class Companies extends Desk {
  other: Client

  constructor(t: TestContext) {
    super(t)
    this.other = this.store.addClient({ name: OTHER, aliases: [], sender: OTHER_SENDER })
    this.importMaster()
    this.importMaster(this.other, csv([",001,1,0012345,", ",009,1,0099999,"]))
  }

  addOther(number: string, fields: AddOptions = {}): InvoiceDetail {
    return this.add(number, { recipient: OTHER, ...OTHER_ACCOUNT, ...fields })
  }

  update({ id, ...client }: Client, changes: Partial<Record<keyof Client, unknown>>): Client {
    return this.store.updateClient(id, { ...client, ...changes })
  }

  assigned({ id }: InvoiceDetail) {
    const { status, client_name, match } = this.store.get(id)
    return [status, client_name, match.status]
  }
}

test("会社名は、字幅、空白、敬称、法人格の略記の差だけを無視して比べる", () => {
  const key = companyKey(CLIENT)
  for (const same of [
    "株式会社見本商事 御中",
    "株式会社　見本商事　御　中",
    "株式会社見本商事様",
    " 株式会社\n見本商事\t",
    "㈱見本商事",
    "（株）見本商事御中",
    "(株) 見本商事",
  ]) {
    assert.equal(companyKey(same), key, same)
  }
  assert.equal(companyKey("ＡＢＣ商会㈱　御中"), companyKey("ABC商会株式会社"))
  assert.equal(companyKey("ﾐﾎﾝ商会"), companyKey("ミホン商会"))
  assert.equal(companyKey("ｼ ﾞ ﾔ ﾊ ﾟ ﾝ 商 会"), companyKey("ジヤパン商会"))
  for (const different of [
    "見本商事株式会社",
    "見本商事㈱",
    "見本商事",
    "有限会社見本商事",
    "株式会社見本商事 横浜支店",
    "株式会社見本商亊",
    "株式会社○見本商事",
    "株式会社〇見本商事",
  ]) {
    assert.notEqual(companyKey(different), key, different)
  }
  assert.notEqual(companyKey("株式会社○商事"), companyKey("株式会社〇商事"))
  for (const blank of [null, undefined, "", "　", "御中", " 様 ", 1, [CLIENT], { name: CLIENT }]) {
    assert.equal(companyKey(blank), "")
  }
})

test("請求先には、使える会社名と依頼人だけを登録できる", () => {
  assert.deepEqual(
    checkClient({ name: " 見本 ", aliases: ["別名", " 別名 ", "ﾐﾎﾝ"], sender: null }, true),
    { name: "見本", aliases: ["別名", "ﾐﾎﾝ"], sender: null }
  )
  const input = { name: CLIENT, aliases: [], sender: null }
  // 𠮷 のような補助漢字も1文字と数える。
  assert.equal(checkClient({ ...input, name: "𠮷".repeat(200) }, true).name, "𠮷".repeat(200))
  for (const name of ["", "　", "御中", "見本\n商事", "あ".repeat(201), "見本\u0000", null, 1]) {
    assert.throws(() => checkClient({ ...input, name }, true), refused("会社名"))
  }
  for (const aliases of [null, "別名", {}, [""], ["様"], [1], Array(101).fill("別名")]) {
    assert.throws(() => checkClient({ ...input, aliases }, true), refused("別名"))
  }

  const live = { ...SENDER, bank_code: "0001" }
  assert.deepEqual(checkClient({ ...input, sender: SENDER }, true).sender, SENDER)
  assert.deepEqual(checkClient({ ...input, sender: live }, false).sender, live)
  const { client_code, ...partial } = SENDER
  const refusals: [sender: unknown, demo: boolean, message: string][] = [
    [live, true, "銀行コード0000を指定"],
    [SENDER, false, "検証用台帳だけ"],
    [{}, true, "依頼人の項目"],
    [[], true, "依頼人の項目"],
    [undefined, true, "依頼人の項目"],
    [partial, true, "依頼人の項目"],
    [{ ...SENDER, memo: "" }, true, "依頼人の項目"],
    [{ ...SENDER, client_code: Number(client_code) }, true, "依頼人の項目"],
    [{ ...SENDER, client_code: "123" }, true, "依頼人コード"],
    [{ ...SENDER, name_kana: "見本商事" }, true, "依頼人名義"],
    [{ ...live, account_number: "" }, false, "口座番号"],
  ]
  for (const [sender, demo, message] of refusals) {
    assert.throws(() => checkClient({ ...input, sender }, demo), refused(message))
  }
})

test("請求書は、宛名の会社のマスターだけで照合する", (t) => {
  const desk = new Companies(t)
  const own = desk.add("OWN", { recipient: "㈱見本商事　御中" })
  const other = desk.addOther("OTHER")
  assert.deepEqual(desk.assigned(own), ["draft", CLIENT, "matched"])
  assert.deepEqual(desk.assigned(other), ["draft", OTHER, "matched"])
  assert.equal(own.data.recipient, "㈱見本商事　御中")
  // 他社に登録された口座では照合も確認もできない。
  const crossed = desk.add("CROSSED", { recipient: OTHER })
  assert.deepEqual(desk.assigned(crossed), ["draft", OTHER, "unknown"])
  assert.equal(crossed.fields[0], "account_number")
  assert.throws(() => desk.save(crossed), refused("顧客マスターに同じ口座番号がありません"))

  assert.deepEqual(
    desk.store.summaries().map((row) => [row.id, row.client_id, row.client_name, row.recipient]),
    [
      [crossed.id, desk.other.id, OTHER, OTHER],
      [other.id, desk.other.id, OTHER, OTHER],
      [own.id, desk.client.id, CLIENT, "㈱見本商事　御中"],
    ]
  )
})

test("宛名から会社が決まらない請求書は、理由を示して支払いに進めない", (t) => {
  const desk = new Companies(t)
  desk.client = desk.update(desk.client, { aliases: ["共通名"] })
  desk.other = desk.update(desk.other, { aliases: ["共通名"] })
  for (const [recipient, status, message] of [
    [null, "missing", "請求先が空欄"],
    ["　御中", "missing", "請求先が空欄"],
    ["株式会社未登録", "unknown", "請求先が未登録"],
    ["見本商事株式会社", "unknown", "請求先が未登録"],
    ["共通名 御中", "ambiguous", `複数の会社（${CLIENT}、${OTHER}）`],
  ] as const) {
    // 振込先はどの会社のマスターにもある口座でも、会社が決まるまで使わない。
    const invoice = desk.add(`X-${recipient}`, { recipient })
    assert.deepEqual([invoice.client_id, invoice.client_name], [null, null])
    assert.deepEqual([invoice.match.status, invoice.match.customer], [status, null])
    assert.ok(invoice.issues[0]?.includes(message))
    assert.equal(invoice.fields[0], "recipient")
    const [summary] = desk.store.summaries()
    assert.deepEqual([summary?.client_id, summary?.recipient], [null, recipient])
    assert.throws(() => desk.save(invoice), refused(message))
    const saved = desk.save(invoice, { approve: false })
    assert.throws(() => desk.move(saved, "approved"), refused(message))
    assert.throws(() => desk.preview([saved]), refused("出力対象", Conflict))
    assert.deepEqual(desk.store.get(invoice.id), saved)
  }
})

test("宛名を直すと会社が決まり、読み取った宛名は残る", (t) => {
  const desk = new Companies(t)
  const invoice = desk.addOther("FIX", { recipient: "テスト港南 西口本部" })
  const preview = desk.store.previewReview(invoice.id, {
    revision: 1,
    data: { ...invoice.data, recipient: OTHER },
    amount: 1100,
    memo: "",
  })
  assert.deepEqual(
    [preview.client_id, preview.client_name, preview.issues],
    [desk.other.id, OTHER, []]
  )
  assert.deepEqual(desk.store.get(invoice.id), invoice)
  const saved = desk.save(invoice, { recipient: OTHER })
  assert.deepEqual([saved.status, saved.client_id], ["approved", desk.other.id])
  assert.equal(saved.extracted.recipient, "テスト港南 西口本部")
  // 別の会社に直せば、その会社のマスターで照合し直す。
  const moved = desk.save(saved, { approve: false, recipient: CLIENT })
  assert.deepEqual(desk.assigned(moved), ["draft", CLIENT, "unknown"])
})

test("別名を登録すると、どの状態の未分類の請求書も割り当てる", (t) => {
  const desk = new Companies(t)
  const recipient = "テスト港南 西口本部"
  const draft = desk.addOther("DRAFT", { recipient })
  const paid = desk.move(desk.addOther("PAID", { recipient }), "paid")
  const bystander = desk.save(desk.add("KEEP"))
  const unrelated = desk.add("BLANK", { recipient: null })
  assert.deepEqual(desk.assigned(paid), ["paid", null, "unknown"])
  desk.other = desk.update(desk.other, { aliases: [recipient] })
  assert.deepEqual(desk.assigned(draft), ["draft", OTHER, "matched"])
  assert.deepEqual(desk.assigned(paid), ["paid", OTHER, "matched"])
  assert.equal(desk.store.get(draft.id).revision, draft.revision + 1)
  for (const unchanged of [bystander, unrelated]) {
    assert.deepEqual(desk.store.get(unchanged.id), unchanged)
  }
  assert.throws(() => desk.save(draft), refused("変更されています", Conflict))
  assert.equal(desk.save(desk.store.get(draft.id)).status, "approved")
})

test("新しい会社を登録しても、他社のマスターでは照合しない", (t) => {
  const desk = new Companies(t)
  const waiting = desk.add("NEW", { recipient: "有限会社テスト山手 御中" })
  const added = desk.store.addClient({ name: "㈲テスト山手", aliases: [], sender: null })
  assert.deepEqual(desk.assigned(waiting), ["draft", "㈲テスト山手", "unknown"])
  assert.deepEqual(desk.store.customers(added.id), [])
  desk.importMaster(added)
  assert.deepEqual(desk.assigned(waiting), ["draft", "㈲テスト山手", "matched"])
})

test("会社名の変更は支払いの記録を変えず、影響する確認だけを戻す", (t) => {
  const desk = new Companies(t)
  const approved = desk.make("approved")
  const exported = desk.make("exported")
  const paid = desk.move(desk.make("exported", "PAID"), "paid")
  const other = desk.save(desk.addOther("OTHER"))
  const history = desk.store.history()

  const renamed = desk.update(desk.client, { name: "株式会社新見本", aliases: [CLIENT] })
  assert.equal(renamed.revision, desk.client.revision + 1)
  // 旧名を別名に残せば割り当ても確認も変わらず、表示だけ新しい名前になる。
  assert.deepEqual(desk.assigned(approved), ["approved", "株式会社新見本", "matched"])
  assert.equal(desk.store.get(approved.id).revision, approved.revision)
  assert.deepEqual(desk.store.history(), history)
  assert.deepEqual(
    history.map((entry) => entry.client_name),
    [CLIENT, CLIENT]
  )

  const removed = desk.update(renamed, { aliases: [] })
  assert.deepEqual(desk.assigned(approved), ["draft", null, "unknown"])
  for (const kept of [exported, paid]) {
    const current = { ...kept, client_name: "株式会社新見本" }
    assert.deepEqual(desk.store.get(kept.id), current)
  }
  assert.deepEqual(desk.store.get(other.id), other)
  assert.deepEqual(desk.store.history(), history)
  assert.equal(desk.store.customers(removed.id).length, 3)
})

test("宛名の会社が変わった請求書の再出力は、現在の登録に従う", (t) => {
  const desk = new Companies(t)
  const aliases = ["本社経理部"]
  let first = desk.update(desk.client, { aliases })
  const moved = desk.save(desk.add("MOVED", { recipient: aliases[0] }))
  const exported = desk.export(moved, { client: first })
  const [before] = desk.store.history()
  first = desk.update(first, { aliases: [] })
  const other = desk.update(desk.other, { aliases })
  assert.deepEqual(desk.store.get(exported.id), exported)
  assert.throws(
    () => desk.commit([exported], { client: first, ...AGAIN }),
    refused("登録情報が更新", Conflict)
  )
  assert.throws(
    () => desk.commit([exported], { client: other, ...AGAIN }),
    refused(`請求先は「${CLIENT}」`)
  )

  const returned = desk.move(exported, "draft")
  assert.deepEqual(desk.assigned(returned), ["draft", OTHER, "unknown"])
  desk.commit([desk.save(returned, OTHER_ACCOUNT)], { client: other, ...AGAIN })
  const [latest, earlier] = desk.store.history()
  assert.equal(latest?.client_name, OTHER)
  assert.deepEqual(earlier, before)
  assert.equal(before?.client_name, CLIENT)
})

test("1社のマスターを置き換えても、ほかの会社には影響しない", (t) => {
  const desk = new Companies(t)
  const own = desk.make("approved")
  const other = desk.save(desk.addOther("OTHER"))
  const waiting = desk.add("WAIT", { recipient: null })
  const masters = desk.store.customers(desk.other.id)
  const changed = csv(["あおば映像", "あおば社"])
  const preview = desk.store.importCustomers(desk.client.id, changed)
  assert.deepEqual([preview.matched, preview.alerts, preview.reset], [0, 1, 1])
  assert.deepEqual(desk.importMaster(desk.client, changed), preview)
  assert.deepEqual(desk.assigned(own), ["draft", CLIENT, "mismatch"])
  assert.deepEqual(desk.store.get(other.id), other)
  assert.deepEqual(desk.store.get(waiting.id), waiting)
  assert.deepEqual(desk.store.customers(desk.other.id), masters)
  // 版は会社ごとに数えるため、他社の更新でプレビューは無効にならない。
  assert.equal(desk.store.importCustomers(desk.other.id, changed).version, 1)
  for (const id of [999, 0]) {
    assert.throws(() => desk.store.importCustomers(id, changed), LookupError)
    assert.throws(() => desk.store.customers(id), LookupError)
  }
})

test("同じ請求番号は、1社の中だけで重複とみなす", (t) => {
  const desk = new Companies(t)
  const own = desk.save(desk.add("SAME"))
  const other = desk.addOther("SAME", { scan: "other", issuer: "㈱あおば映像" })
  assert.equal(desk.save(other).status, "approved")
  desk.export(own)
  const again = desk.addOther("PAST", { scan: "past" })
  desk.export(desk.save(desk.add("PAST")))
  assert.equal(desk.save(again).status, "approved")
  for (const scan of [
    desk.add("SAME", { scan: "own-scan" }),
    desk.addOther("SAME", { scan: "other-scan" }),
    desk.add("PAST", { scan: "past-scan", recipient: "(株)見本商事" }),
  ]) {
    assert.throws(() => desk.save(scan), refused("同じ"), scan.filename)
  }
  // 請求先の分からない支払いは同じ会社の可能性が残るため、確かめるまで止める。
  const recipient = "見本商事 本社"
  const unknown = desk.add("MAYBE", { recipient, issuer: "（株）あおば映像" })
  desk.move(unknown, "paid")
  const scan = desk.add("MAYBE", { scan: "maybe-scan" })
  assert.throws(() => desk.save(scan), refused(`#${unknown.id}、請求先は未分類`))
  desk.other = desk.update(desk.other, { aliases: [recipient] })
  assert.equal(desk.save(scan).status, "approved")
})

test("全銀ファイルは1社ずつ、その会社に登録した依頼人で作る", (t) => {
  const desk = new Companies(t)
  const own = desk.make("approved", "OWN")
  const other = desk.save(desk.addOther("OTHER"))
  for (const client of [desk.client, desk.other]) {
    assert.throws(() => desk.commit([own, other], { client }), refused("全銀ファイルは1社ずつ"))
  }
  assert.throws(() => desk.commit([own], { sender: OTHER_SENDER }), refused("設定と異なり"))
  assert.throws(() => desk.commit([own], { client_id: 999 }), LookupError)
  for (const value of [undefined, null, "1", true, 1.5]) {
    for (const key of ["client_id", "client_revision"]) {
      assert.throws(() => desk.commit([own], { [key]: value }), refused("出力する請求先"))
    }
  }
  assert.deepEqual(desk.store.history(), [])

  for (const [client, invoice, branch, account] of [
    [desk.client, own, "001", "0012345"],
    [desk.other, other, "009", "0099999"],
  ] as const) {
    const [, content] = desk.store.download(desk.commit([invoice], { client }).id)
    const text = new TextDecoder("shift_jis").decode(content)
    const { client_code, name_kana } = client.sender ?? {}
    assert.equal(text.slice(4, 54), `${client_code}${name_kana?.padEnd(40)}`)
    assert.deepEqual([text.slice(140, 143), text.slice(163, 170)], [branch, account])
  }
  assert.deepEqual(
    desk.store.history().map((entry) => [entry.client_id, entry.client_name]),
    [
      [desk.other.id, OTHER],
      [desk.client.id, CLIENT],
    ]
  )
})

test("依頼人の設定を変えると、前のプレビューの内容では出力できない", (t) => {
  const desk = new Companies(t)
  const approved = desk.make("approved")
  assert.equal(desk.preview([approved]).count, 1)
  const sender = { ...SENDER, name_kana: "ｶ)ﾐﾎﾝｼﾖｳｼﾞ" }
  const updated = desk.update(desk.client, { sender })
  assert.deepEqual(desk.store.get(approved.id), approved)
  const stale = refused("請求先の設定が変更", Conflict)
  assert.throws(() => desk.commit([approved]), stale)
  assert.throws(() => desk.update(desk.client, { sender: null }), stale)
  const client = desk.update(updated, { sender: null })
  for (const value of [null, sender]) {
    assert.throws(
      () => desk.commit([approved], { client, sender: value }),
      refused(`「${CLIENT}」の依頼人が未設定`)
    )
  }
  assert.deepEqual(desk.store.history(), [])
  const { id } = desk.commit([approved], { client: desk.update(client, { sender }) })
  const text = new TextDecoder("shift_jis").decode(desk.store.download(id)[1])
  assert.ok(text.includes(sender.name_kana))
})

test("会社名は、いつも1社だけを指す", (t) => {
  const desk = new Companies(t)
  desk.other = desk.update(desk.other, { aliases: ["共通名", "港南"] })
  for (const [name, ...aliases] of [
    ["(株)見本商事"],
    ["港南"],
    ["新しい会社", "株式会社見本商事 御中"],
  ]) {
    assert.throws(
      () => desk.store.addClient({ name, aliases, sender: null }),
      refused("重なっています")
    )
  }
  assert.throws(() => desk.update(desk.client, { name: "港南" }), refused(`「${OTHER}」`))
  assert.deepEqual(desk.store.clients(), [desk.client, desk.other])
  // 自社の名前と別名の重なりや、会社どうしで共通の別名は登録できる。
  const aliases = ["㈱見本商事", "共通名"]
  assert.deepEqual(desk.update(desk.client, { aliases }).aliases, aliases)
})

test("AIごとの読み取りは、それぞれが読んだ宛名の会社で照合する", (t) => {
  const desk = new Companies(t)
  const invoice = desk.add("READ")
  for (const [provider, change] of Object.entries({
    一致: {},
    他社: { recipient: OTHER, ...OTHER_ACCOUNT },
    他社の口座: OTHER_ACCOUNT,
    未登録: { recipient: "株式会社未登録" },
    空欄: { recipient: null },
  })) {
    desk.store.recordReading(invoice.id, provider, { ...invoice.data, ...change })
  }
  const current = desk.store.get(invoice.id)
  const { reading_matches: matches } = current
  assert.deepEqual(
    Object.fromEntries(Object.entries(matches).map(([provider, { status }]) => [provider, status])),
    { 一致: "matched", 他社: "matched", 他社の口座: "unknown", 未登録: "unknown", 空欄: "missing" }
  )
  assert.equal(matches.他社?.customer?.account_number, "0099999")
  assert.match(matches.未登録?.message ?? "", /請求先が未登録/)
  assert.match(matches.他社の口座?.message ?? "", /顧客マスター/)
  assert.deepEqual([current.match, current.revision], [invoice.match, invoice.revision])
})

test("請求先の更新は、版と値を確かめてから保存する", (t) => {
  const desk = new Companies(t)
  assert.throws(
    () => desk.store.updateClient(999, { name: "X", aliases: [], sender: null, revision: 1 }),
    LookupError
  )
  for (const revision of [true, null, "1", 1.5]) {
    assert.throws(() => desk.update(desk.client, { revision }), refused("更新情報"))
  }
  assert.throws(
    () => desk.update(desk.client, { sender: { ...SENDER, bank_code: "0001" } }),
    refused("0000を指定")
  )
  assert.deepEqual(desk.store.clients(), [desk.client, desk.other])
})
