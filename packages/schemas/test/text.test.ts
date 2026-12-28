import assert from "node:assert/strict"
import { test } from "node:test"
import { halfwidthKana, isPrintable, normalizedWidth, searchable } from "../src/index"
import { strip } from "../src/text"

test("字幅だけをそろえ、丸数字や単位記号は別の文字にしない", () => {
  assert.equal(normalizedWidth("ＡＢＣ（株）１２３　ｶﾞｷﾞ"), "ABC(株)123 ガギ")
  assert.equal(normalizedWidth("！～"), "!~")
  assert.equal(normalizedWidth("①②㍿㈱㌢Ⅲ髙﨑"), "①②㍿㈱㌢Ⅲ髙﨑")
  assert.equal(normalizedWidth("ﾊﾟﾊﾞｳﾞｰ･｡｢｣､"), "パバヴー・。「」、")
  // 前のカナと1字にならない濁点は、結合文字のまま残る。
  assert.equal(normalizedWidth("ｱﾞ"), "ア\u3099")
  assert.equal(normalizedWidth(""), "")
})

test("口座名義は半角カナにし、空白の削除や読みの変更をしない", () => {
  assert.equal(halfwidthKana("カ）アオバ　Ａ１"), "ｶ)ｱｵﾊﾞ A1")
  assert.equal(halfwidthKana("ｶ)１②㍿"), "ｶ)1②㍿")
  assert.equal(halfwidthKana("ガギグパピプヴヲンッャー・"), "ｶﾞｷﾞｸﾞﾊﾟﾋﾟﾌﾟｳﾞｦﾝｯｬｰ･")
  assert.equal(halfwidthKana("ｶﾞ ﾊﾟ"), "ｶﾞ ﾊﾟ")
  // 半角カナのない文字は、近い読みに置き換えない。
  assert.equal(halfwidthKana("ヱヰヵヶひらがな漢字"), "ヱヰヵヶひらがな漢字")
  const every = Array.from({ length: 0xff9f - 0xff61 + 1 }, (_, i) =>
    String.fromCharCode(0xff61 + i)
  )
  for (const kana of every) assert.equal(halfwidthKana(kana), kana)
})

test("検索では、字幅と大文字・小文字の違いを除く", () => {
  assert.equal(searchable("ＡＢＣ商事　㈱"), "abc商事 (株)")
  assert.equal(searchable("ｱｵﾊﾞ"), searchable("アオバ"))
  assert.equal(searchable("INV-0１"), "inv-01")
  assert.equal(searchable(null), "")
  assert.equal(searchable(undefined), "")
  assert.equal(searchable(1100), "1100")
  assert.equal(searchable(0), "0")
})

test("見えない文字を無効とし、空白は半角と全角だけを認める", () => {
  for (const text of ["", "株式会社 見本　商事", "ｶ)ﾐﾎﾝ", "髙﨑😀", "e\u0301"]) {
    assert.equal(isPrintable(text), true, JSON.stringify(text))
  }
  for (const char of [
    "\n",
    "\t",
    "\0",
    "\x7f",
    "\x85",
    "\u00a0",
    "\u00ad",
    "\u200b",
    "\u200e",
    "\u2028",
    "\u202e",
    "\ue000",
    "\ufeff",
    "\ud800",
  ]) {
    assert.equal(isPrintable(`見本${char}商事`), false, JSON.stringify(char))
  }
})

test("前後の空白だけを除き、紛れたBOMは残す", () => {
  assert.equal(strip(" \t\r\n　見本 商事　\n"), "見本 商事")
  assert.equal(strip("見\n本"), "見\n本")
  assert.equal(strip(" \ufeff見本\ufeff "), "\ufeff見本\ufeff")
  for (const blank of ["", " ", "　\n\t "]) assert.equal(strip(blank), "")
  const started = performance.now()
  assert.equal(strip(`${" ".repeat(500_000)}a${" ".repeat(500_000)}`), "a")
  assert(performance.now() - started < 1000)
})
