import assert from "node:assert/strict"
import { test } from "node:test"
import type { Match } from "@invoice/schemas"
import { review, type Found } from "../src/matching"

const customer = {
  customer_id: "DEMO-001",
  customer_name: "株式会社あおば",
  bank_code: "0000",
  branch_code: "001",
  account_type: "1",
  account_number: "0012345",
  account_holder_kana: "ｶ)ｱｵﾊﾞ",
}
const matched: Found = {
  client_id: 1,
  client_name: "株式会社見本商事",
  match: { status: "matched", message: "一致", customer },
}
const data = { issuer: "株式会社あおば", total: 1100, bank_code: "誤" }

test("照合できた請求書は登録口座で確かめ、直す項目と請求額との差を示す", () => {
  const result = review(data, 1100, "", matched)
  assert.deepEqual([result.issues, result.fields, result.difference], [[], [], 0])
  const { client_id, client_name, match } = result
  assert.deepEqual({ client_id, client_name, match }, matched)
  const reduced = review(data, 1000, "", matched)
  assert.deepEqual([reduced.fields, reduced.difference], [["memo"], -100])
  assert.deepEqual(review(data, 1000, "手数料", matched).issues, [])
  const blank = review({ ...data, issuer: " ", total: null }, null, "", matched)
  assert.deepEqual([blank.fields, blank.difference], [["issuer", "total", "amount"], null])
})

test("照合できない請求書は、請求書に書かれた振込先を直すよう求める", () => {
  const match: Match = { status: "unknown", message: "未登録です。", customer: null }
  const read = { ...data, account_number: "1" }
  const result = review(read, 1100, "", { ...matched, match })
  assert.equal(result.issues[0], "未登録です。")
  assert.deepEqual(result.fields, [
    "account_number",
    "bank_code",
    "branch_code",
    "account_type",
    "account_holder_kana",
  ])
  // 請求先が決まらない間は、振込先ではなく請求先の修正を求める。
  for (const found of [match, matched.match]) {
    const unassigned = { client_id: null, client_name: null, match: found }
    assert.equal(review(read, 1100, "", unassigned).fields[0], "recipient")
  }
})
