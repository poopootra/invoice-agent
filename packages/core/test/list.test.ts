import assert from "node:assert/strict"
import test from "node:test"

import type { Status, Summary } from "@invoice/schemas"

import { STATUS_LABELS, listInvoices, type ListFilter } from "../src/list.ts"

function row(id: number, fields: Partial<Summary> = {}): Summary {
  return {
    id,
    filename: `${id}.pdf`,
    status: "draft",
    can_restore_exported: false,
    revision: 1,
    pages: 1,
    provider: "手入力",
    match_status: "matched",
    client_id: null,
    client_name: null,
    recipient: null,
    issuer: null,
    invoice_number: null,
    issued_on: null,
    due_on: null,
    total: null,
    amount: null,
    batch_id: null,
    ...fields,
  }
}

const ROWS = [
  row(1, { client_id: 1, client_name: "株式会社見本商事", status: "approved" }),
  row(2, { client_id: 1, client_name: "株式会社見本商事", recipient: "見本商事　西口支店" }),
  row(3, { client_id: 2, client_name: "ﾃｽﾄ港南", issuer: "ＡＢＣ企画", status: "approved" }),
  row(4, { recipient: "登録のない会社", invoice_number: "INV-０４", status: "paid" }),
  row(5, { filename: "12月 Scan.PDF", provider: "検索しない項目", status: "exported" }),
]

function found(filter?: ListFilter): number[] {
  return listInvoices(ROWS, filter).map(({ id }) => id)
}

test("条件を省くと、受け取った順にすべて返す", () => {
  const all = [1, 2, 3, 4, 5]
  assert.deepEqual(found(), all)
  assert.deepEqual(found({}), all)
  assert.deepEqual(found({ client: "all", status: "all", query: " 　" }), all)
  assert.deepEqual(
    listInvoices([...ROWS].reverse()).map(({ id }) => id),
    all.reverse()
  )
})

test("請求先と状態で絞り込み、未分類は会社と区別する", () => {
  assert.deepEqual(found({ client: 1 }), [1, 2])
  assert.deepEqual(found({ client: null }), [4, 5])
  assert.deepEqual(found({ client: 99 }), [])
  assert.deepEqual(found({ status: "approved" }), [1, 3])
  assert.deepEqual(found({ client: 1, status: "approved" }), [1])
  assert.deepEqual(found({ client: null, status: "paid", query: "登録" }), [4])
})

test("請求元、請求先、宛名、ファイル名、請求番号から、字幅と大文字・小文字を区別せずに探す", () => {
  const cases: [string, number[]][] = [
    ["abc", [3]],
    ["テスト", [3]],
    ["西口", [2]],
    ["見本商事", [1, 2]],
    ["　ｓｃａｎ.pdf ", [5]],
    ["inv-04", [4]],
    // 語の途中の空白はそのまま比べる。
    ["見本商事 西口", [2]],
    ["見本商事西口", []],
    // 状態、読取方法、値のない項目は検索しない。
    ["検索しない", []],
    ["paid", []],
    ["null", []],
  ]
  for (const [query, expected] of cases) assert.deepEqual(found({ query }), expected, query)
})

test("状態の表示名は、すべての状態にある", () => {
  const labels: Record<Status, string> = {
    draft: "要確認",
    approved: "確認済み",
    exported: "出力済み",
    paid: "支払い済み",
  }
  assert.deepEqual(STATUS_LABELS, labels)
})
