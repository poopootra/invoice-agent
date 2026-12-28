import assert from "node:assert/strict"
import { test } from "node:test"
import type { Data } from "../src/index"
import { reconciliationNote, reviewIssues, summarize } from "../src/server"

const ITEM = { quantity: 2, unit_price: 500, amount: 1000, tax_included: false }
const TAX = { rate: 10, base: 1000, tax: 100 }
const INVOICE = { subtotal: 1000, tax: 100, total: 1100, items: [ITEM], tax_breakdown: [TAX] }

const TOTAL_NOTE =
  "税抜金額と消費税の合計が請求額と異なります。源泉徴収や値引きを確認してください。"
const ITEMS_NOTE = "明細の合計と請求書の金額が異なります。税区分や調整額を確認してください。"

const TRANSFER = {
  issuer: "株式会社あおば",
  total: 1100,
  bank_code: "0000",
  branch_code: "001",
  account_type: "1",
  account_number: "0012345",
  account_holder_kana: "ｶ)ｱｵﾊﾞ",
}

test("金額の食い違いを、種類ごとにすべて知らせる", () => {
  assert.equal(reconciliationNote(INVOICE), null)
  assert.equal(
    reconciliationNote({
      ...INVOICE,
      tax: 90,
      items: [ITEM, { quantity: 1, unit_price: 1, amount: 1 }, { ...ITEM, amount: 900 }],
      tax_breakdown: [
        { ...TAX, base: 900 },
        { rate: 8, base: 0, tax: 5 },
      ],
    }),
    [
      TOTAL_NOTE,
      "数量×単価と金額が異なる明細があります（3行目）。",
      ITEMS_NOTE,
      "税率別の対象額の合計が請求書の記載と異なります。",
      "税率別の消費税の合計が請求書の記載と異なります。",
    ].join("\n")
  )
  assert.equal(reconciliationNote({ subtotal: 1000, tax: 100, total: 998 }), TOTAL_NOTE)
})

test("空欄や税区分の不明な明細を、食い違いとみなさない", () => {
  for (const data of [
    {},
    { items: [], tax_breakdown: [] },
    {
      total: 175_000,
      tax: null,
      subtotal: null,
      tax_breakdown: [],
      items: [{ amount: 164_500 }, { amount: 10_500 }],
    },
    {
      total: 330_000,
      tax: 30_000,
      subtotal: 300_000,
      items: [{ amount: 300_000, tax_included: null }, { amount: 0 }],
      tax_breakdown: [
        { base: 300_000, tax: 30_000, rate: 10 },
        { base: 0, tax: null, rate: 8 },
      ],
    },
    // 請求書の一方の金額が空欄で、どちらと比べるか決められない。
    { total: 1100, items: [{ amount: 5 }] },
    { ...INVOICE, items: [{ amount: 5 }, "行でない値"] },
    { ...INVOICE, items: "記載なし", tax_breakdown: { base: 1 } },
    { ...INVOICE, items: [{ ...ITEM, amount: null }] },
  ]) {
    assert.equal(reconciliationNote(data), null, JSON.stringify(data))
  }
})

test("明細の合計は、税抜なら税抜金額、税込なら請求額と比べる", () => {
  const note = (...items: Data[]) => reconciliationNote({ ...INVOICE, items })
  assert.equal(note({ amount: 1000, tax_included: false }), null)
  assert.equal(note({ amount: 1100, tax_included: false }), ITEMS_NOTE)
  assert.equal(note({ amount: 1100, tax_included: true }), null)
  assert.equal(note({ amount: 1000, tax_included: true }), ITEMS_NOTE)
  // 税区分が混ざるか不明なときは、どちらかに合えばよい。
  assert.equal(note({ amount: 1000 }), null)
  assert.equal(
    note({ amount: 1000, tax_included: false }, { amount: 100, tax_included: true }),
    null
  )
  assert.equal(
    note({ amount: 900, tax_included: false }, { amount: 5, tax_included: true }),
    ITEMS_NOTE
  )
  assert.equal(
    reconciliationNote({ total: 1100, items: [{ amount: 5, tax_included: true }] }),
    ITEMS_NOTE
  )
})

test("数量×単価との差は、1円以上のときだけ知らせる", () => {
  const wrong = (quantity: unknown, unit_price: unknown, amount: unknown) =>
    reconciliationNote({ items: [{ quantity, unit_price, amount }] }) !== null
  for (const [quantity, unitPrice, amount] of [
    [3, 33.33, 100],
    [3, 33.33, 99],
    [0.1, 9.99, 0],
    [1.1, 1.1, 1],
    [1.15, 100, 115],
    [-1, 500, -500],
    [1e-7, 1e7, 1],
    [null, 5, 9],
    ["2", 5, 9],
    [true, 5, 9],
  ]) {
    assert.equal(wrong(quantity, unitPrice, amount), false, `${quantity} × ${unitPrice}`)
  }
  // 1.15 × 100 は2進数では114.99…になる。ちょうど1円の差を見落とさない。
  for (const [quantity, unitPrice, amount] of [
    [1.15, 100, 114],
    [1.15, 100, 116],
    [3, 33, 98],
    [3, 33, 100],
    [0.1, 10, 0],
    [1e-7, 1e7, 0],
  ]) {
    assert.equal(wrong(quantity, unitPrice, amount), true, `${quantity} × ${unitPrice}`)
  }
})

test("すべての行に金額が揃うまで、合計を出さない", () => {
  assert.deepEqual(
    summarize({
      items: [{ amount: 1000 }, { amount: 0 }, { amount: -300 }],
      tax_breakdown: [
        { base: 0.1, tax: 10 },
        { base: 0.2, tax: null },
      ],
    }),
    { items: 700, base: 0.3, tax: null }
  )
  for (const items of [[], null, undefined, "記載なし", [null], [{ amount: true }], [{}], [[1]]]) {
    assert.equal(summarize({ items }).items, null, JSON.stringify(items))
  }
  assert.equal(summarize({ items: [{ amount: 1 }, { amount: "2" }] }).items, null)
})

test("小数の合計を、2進数の誤差なしで求める", () => {
  const sum = (...amounts: number[]) =>
    summarize({ items: amounts.map((amount) => ({ amount })) }).items
  assert.equal(sum(1.1, 2.2, 3.3), 6.6)
  assert.equal(sum(0.5, 0.5), 1)
  assert.equal(sum(0.1, -0.1), 0)
  assert.equal(sum(1e-7, 2e-7), 3e-7)
  assert.equal(sum(999_999_999_999, 0.01), 999_999_999_999.01)
  assert.equal(sum(...Array.from({ length: 1000 }, () => 0.1)), 100)
  // 以前の台帳に極端に大きい金額が残っていても、表示を止めない。
  assert.equal(sum(1e21, 1), 1e21)
  assert.equal(
    reconciliationNote({ items: [{ quantity: 1, unit_price: 1e21, amount: 1e21 }] }),
    null
  )
})

test("確認が必要な項目と、振込額の差額を示す", () => {
  const fields = (data: Data, amount: number | null, memo = "") =>
    reviewIssues(data, amount, memo).map(([field]) => field)
  assert.deepEqual(fields(TRANSFER, 1100), [])
  assert.deepEqual(reviewIssues(TRANSFER, 1000, " \n"), [
    ["memo", "振込額と請求額が異なります。差額の理由をメモに入力してください。"],
  ])
  assert.deepEqual(fields(TRANSFER, 1000, "手数料を差し引き"), [])
  assert.deepEqual(reviewIssues({ ...TRANSFER, issuer: " ", total: null }, null, ""), [
    ["issuer", "請求元を確認してください。"],
    ["total", "税込請求額を確認してください。"],
    ["amount", "振込金額は1〜9,999,999,999円の整数で入力してください。"],
  ])
  assert.deepEqual(fields({ ...TRANSFER, total: null }, 1000), ["total"])
  assert.deepEqual(fields({ ...TRANSFER, total: 0 }, 0), ["total", "amount"])
  assert.deepEqual(fields({ ...TRANSFER, total: -5 }, 5, "調整"), ["total"])
  assert.deepEqual(fields({ ...TRANSFER, issuer: 1, total: "1100" }, 1100, "x"), [
    "issuer",
    "total",
  ])
  // 振込額は引数だけを使い、請求書の同じ名前の項目で補わない。
  assert.deepEqual(fields({ ...TRANSFER, amount: 1100 }, null), ["amount"])
  assert.deepEqual(fields({}, null), [
    "issuer",
    "total",
    "bank_code",
    "branch_code",
    "account_type",
    "account_number",
    "account_holder_kana",
    "amount",
  ])
})
