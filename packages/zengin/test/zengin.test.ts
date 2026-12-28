/** 銀行に渡すファイルなので、桁の位置・文字・合計を1バイト単位で確かめる。 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { ValidationError } from "../src/errors"
import {
  buildZengin,
  isCalendarDate,
  senderIssues,
  transferIssues,
  transferProblems,
} from "../src/index"

const SENDER = {
  client_code: "0123456789",
  name_kana: "ｶ)ｼｹﾝ",
  bank_code: "0001",
  branch_code: "007",
  account_type: "2",
  account_number: "00123",
}
const NAME = "ﾃｽﾄ ﾊﾟﾋﾟﾌﾟﾍﾟﾎﾟ-ｦ.A1"
const TRANSFER = {
  bank_code: "0020",
  branch_code: "021",
  account_type: "1",
  account_number: "0000042",
  account_holder_kana: NAME,
  amount: 528,
}
const DATE = "2026-12-31"
const LARGEST = 9_999_999_999

/** Shift_JISのバイト列を、実装とは別の変換で文字に戻す。 */
function decode(bytes: Uint8Array): string {
  return new TextDecoder("shift_jis", { fatal: true }).decode(bytes)
}

function refuses(call: () => unknown, message: string | RegExp): void {
  assert.throws(call, (error) => {
    assert(error instanceof ValidationError, String(error))
    assert.equal(error.status, 400)
    if (typeof message === "string") assert.equal(error.message, message)
    else assert.match(error.message, message)
    return true
  })
}

/** 1件の振込だけを変えて作る。 */
function build(changes: Record<string, unknown> = {}): Buffer {
  return buildZengin(SENDER, [{ ...TRANSFER, ...changes }], DATE)
}

test("レコードの各欄の位置と、件数・合計が仕様どおりになる", () => {
  const file = buildZengin(
    SENDER,
    [TRANSFER, { ...TRANSFER, account_type: "4", amount: 175_000 }],
    "2028-02-29"
  )
  assert.equal(file.length, 5 * 120)
  const [header, detail, second, trailer, end] = Array.from({ length: 5 }, (_, index) =>
    file.subarray(index * 120, (index + 1) * 120)
  )
  assert(header && detail && second && trailer && end)

  const at = (record: Buffer, start: number, stop?: number) => decode(record.subarray(start, stop))
  assert.equal(at(header, 0, 14), "12100123456789")
  assert.equal(at(header, 14, 54), SENDER.name_kana.padEnd(40))
  assert.equal(at(header, 54, 62), "02290001")
  assert.equal(at(header, 62, 77), " ".repeat(15))
  assert.equal(at(header, 77, 80), "007")
  assert.equal(at(header, 80, 95), " ".repeat(15))
  assert.equal(at(header, 95), "20000123" + " ".repeat(17))

  assert.equal(at(detail, 0, 5), "20020")
  assert.equal(at(detail, 5, 20), " ".repeat(15))
  assert.equal(at(detail, 20, 23), "021")
  assert.equal(at(detail, 23, 38), " ".repeat(15))
  assert.equal(at(detail, 38, 50), "000010000042")
  assert.equal(at(detail, 50, 80), NAME.padEnd(30))
  assert.equal(at(detail, 80, 90), "0000000528")
  assert.equal(at(detail, 90, 112), "0".repeat(21) + "7")
  assert.equal(at(detail, 112), " ".repeat(8))

  assert.equal(at(second, 42, 43), "4")
  assert.equal(at(second, 80, 90), "0000175000")
  assert.equal(at(trailer, 0), "8" + "000002" + "000000175528" + " ".repeat(101))
  assert.equal(at(end, 0), "9" + " ".repeat(119))
})

test("改行ありでは、最後のレコードも含めて2バイトずつ増える", () => {
  const plain = buildZengin(SENDER, [TRANSFER], DATE)
  const crlf = buildZengin(SENDER, [TRANSFER], DATE, "crlf")
  assert.equal(crlf.length, 4 * 122)
  assert.equal(crlf.toString("latin1").split("\r\n").at(-1), "")
  assert.equal(crlf.toString("latin1").replaceAll("\r\n", ""), plain.toString("latin1"))
  assert.deepEqual(buildZengin(SENDER, [TRANSFER], DATE, "none"), plain)
  for (const newline of ["lf", "", "CRLF", "\r\n"]) {
    refuses(
      () => buildZengin(SENDER, [TRANSFER], DATE, newline),
      "改行形式は none（なし）か crlf を指定してください。"
    )
  }
})

test("明細のすべての項目を検査し、何件目かを示す", () => {
  const wrong = {
    bank_code: "１２３４",
    branch_code: "0010",
    account_type: "3",
    account_number: "12345678",
    account_holder_kana: "ｼｮｳﾃﾝ",
    amount: true,
  }
  assert.deepEqual(transferIssues(TRANSFER), [])
  assert.deepEqual(transferProblems(TRANSFER), {})
  assert.deepEqual(transferProblems(wrong), {
    bank_code: "振込先の銀行コードは半角数字4桁で入力してください。",
    branch_code: "振込先の支店コードは半角数字3桁で入力してください。",
    account_type: "振込先の預金種目は 1、2、4、9 から選んでください。",
    account_number: "振込先の口座番号は半角数字1〜7桁で入力してください。",
    account_holder_kana:
      "受取人名義は左詰めで、全銀で使用できる半角カナ・英大文字・数字・記号を使ってください。",
    amount: "振込金額は1〜9,999,999,999円の整数で入力してください。",
  })
  assert.deepEqual(transferIssues(wrong), Object.values(transferProblems(wrong)))
  refuses(
    () => buildZengin(SENDER, [TRANSFER, wrong], DATE),
    `振込明細2件目。${transferIssues(wrong).join(" ")}`
  )
  // 項目がないときも、名義は形式ではなく入力を求める。
  assert.equal(transferIssues({}).length, 6)
  assert.equal(transferProblems({}).account_holder_kana, "受取人名義を入力してください。")
})

test("振込依頼人の項目を検査し、不備をまとめて示す", () => {
  assert.deepEqual(senderIssues(SENDER), [])
  for (const [changes, message] of [
    [{ client_code: "123" }, "振込依頼人コードは半角数字10桁で入力してください。"],
    [{ client_code: "012345678９" }, "振込依頼人コードは半角数字10桁で入力してください。"],
    [{ account_type: "4" }, "出金口座の預金種目は 1、2、9 から選んでください。"],
    [{ account_type: 1 }, "出金口座の預金種目は 1、2、9 から選んでください。"],
    [{ name_kana: "ｱ".repeat(41) }, "振込依頼人名義はShift_JISで40バイト以内で入力してください。"],
    [{ name_kana: "" }, "振込依頼人名義を入力してください。"],
    [{ account_number: 123 }, "出金口座の口座番号は半角数字1〜7桁で入力してください。"],
    [{ bank_code: "001" }, "出金口座の銀行コードは半角数字4桁で入力してください。"],
    [{ branch_code: null }, "出金口座の支店コードは半角数字3桁で入力してください。"],
  ] as const) {
    refuses(() => buildZengin({ ...SENDER, ...changes }, [TRANSFER], DATE), message)
  }
  const several = senderIssues({ ...SENDER, bank_code: "", client_code: "", name_kana: " " })
  assert.equal(several.length, 3)
  refuses(
    () =>
      buildZengin({ ...SENDER, bank_code: "", client_code: "", name_kana: " " }, [TRANSFER], DATE),
    several.join(" ")
  )
  const longest = buildZengin({ ...SENDER, name_kana: "ｱ".repeat(40) }, [TRANSFER], DATE)
  assert.equal(decode(longest.subarray(14, 54)), "ｱ".repeat(40))
})

test("項目名と値の組み合わせでない入力を断る", () => {
  for (const value of [null, undefined, "", "0001", 1, true, [], [TRANSFER]]) {
    assert.deepEqual(transferIssues(value), [
      "振込明細は項目名と値の組み合わせで指定してください。",
    ])
    assert.deepEqual(senderIssues(value), [
      "振込依頼人は項目名と値の組み合わせで指定してください。",
    ])
    refuses(() => buildZengin(value, [TRANSFER], DATE), /振込依頼人は/)
    refuses(() => buildZengin(SENDER, [value], DATE), /振込明細1件目。振込明細は/)
  }
})

test("金額は1円から10桁までの整数だけを使う", () => {
  for (const amount of [
    0,
    -1,
    LARGEST + 1,
    0.5,
    528.5,
    NaN,
    Infinity,
    -Infinity,
    "528",
    true,
    null,
    undefined,
    528n,
  ]) {
    refuses(() => build({ amount }), /振込明細1件目。振込金額は1〜9,999,999,999円の整数/)
  }
  assert.equal(decode(build({ amount: 1 }).subarray(200, 210)), "0000000001")
  assert.equal(decode(build({ amount: LARGEST }).subarray(200, 210)), "9999999999")
})

test("件数と合計は、トレーラーの桁数に収まる範囲だけを使う", () => {
  const largest = Array.from({ length: 100 }, () => ({ ...TRANSFER, amount: LARGEST }))
  const file = buildZengin(SENDER, [...largest, { ...TRANSFER, amount: 99 }], DATE)
  assert.equal(decode(file.subarray(-240, -120)), "8000101999999999999" + " ".repeat(101))

  const over = "振込金額の合計は999,999,999,999円以内で指定してください。"
  refuses(() => buildZengin(SENDER, [...largest, { ...TRANSFER, amount: 100 }], DATE), over)
  refuses(() => buildZengin(SENDER, [], DATE), "振込明細を1件以上指定してください。")
  refuses(
    () => buildZengin(SENDER, new Array(1_000_000).fill(TRANSFER), DATE),
    "振込件数は999,999件以内で指定してください。"
  )
})

test("振込日は実在する日付だけを使う", () => {
  for (const date of ["2026-12-31", "2028-02-29", "2000-02-29", "0001-01-01", "9999-12-31"]) {
    assert.equal(isCalendarDate(date), true, date)
  }
  assert.equal(decode(buildZengin(SENDER, [TRANSFER], "2026-01-02").subarray(54, 58)), "0102")
  for (const date of [
    "2026-02-29",
    "2100-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-00-10",
    "2026-10-00",
    "0000-01-01",
    "2026-12-1",
    "20261231",
    "2026-W53-4",
    "2026/12/31",
    "２０２６-12-31",
    " 2026-12-31",
    "2026-12-31\n",
    "2026-12-31T00:00:00",
    "+002026-12-31",
    "",
    null,
    undefined,
    20261231,
    new Date("2026-12-31"),
  ]) {
    assert.equal(isCalendarDate(date), false, String(date))
    refuses(
      () => buildZengin(SENDER, [TRANSFER], date),
      "振込日は実在する日付をYYYY-MM-DD形式で入力してください。"
    )
  }
})

test("名義は、使える文字をすべて1字1バイトで記録する", () => {
  const kana = Array.from("ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝｦﾞﾟ")
  const ascii = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789().-")
  for (const char of [...kana, ...ascii]) {
    const file = build({ account_holder_kana: `${char} ${char}` })
    assert.equal(file.length, 4 * 120, char)
    assert.equal(decode(file.subarray(170, 200)), `${char} ${char}`.padEnd(30), char)
  }
  // 濁点と半濁点も1バイトに数える。
  const longest = "ﾊﾟ".repeat(15)
  assert.equal(decode(build({ account_holder_kana: longest }).subarray(170, 200)), longest)
  refuses(
    () => build({ account_holder_kana: `${longest}ｱ` }),
    "振込明細1件目。受取人名義はShift_JISで30バイト以内で入力してください。"
  )
})

test("名義に使えない文字や、左詰めでない名義を断る", () => {
  const unusable = Array.from(
    "ｧｨｩｪｫｬｭｮｯｰ･｡｢｣､カヲ株ａＡ１　abc/,'+&*:;\"!?@#$%\\¥_=~|<>[]{}^`\t\n\r\0\x7f\u00a0é😀"
  )
  for (const char of unusable) {
    refuses(() => build({ account_holder_kana: `ｶ${char}` }), /受取人名義は左詰めで/)
  }
  refuses(() => build({ account_holder_kana: " ｶ)" }), /受取人名義は左詰めで/)
  for (const blank of ["", "  ", "　", "\n", null, undefined, 1, ["ｶ"]]) {
    refuses(() => build({ account_holder_kana: blank }), /受取人名義を入力してください/)
  }
})

test("コードと口座番号は、先頭の0と桁数を保つ", () => {
  const file = build({ account_number: "7", bank_code: "0000", branch_code: "000" })
  assert.equal(decode(file.subarray(121, 125)), "0000")
  assert.equal(decode(file.subarray(140, 143)), "000")
  assert.equal(decode(file.subarray(162, 170)), "10000007")
  for (const changes of [
    { account_number: "" },
    { account_number: "00000042" },
    { account_number: "４２" },
    { account_number: "4 2" },
    { account_number: "42\n" },
    { account_number: 42 },
    { bank_code: "20" },
    { bank_code: "0020 " },
    { branch_code: "21" },
    { account_type: 1 },
    { account_type: "" },
    { account_type: ["1"] },
  ]) {
    refuses(() => build(changes), /振込明細1件目。振込先の/)
  }
})
