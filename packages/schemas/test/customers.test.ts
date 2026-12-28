import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { matchCustomer, nameKey, normalizeAccountNumber, parseCustomers } from "../src/customers"
import { ValidationError, type Customer, type Data, type Match } from "../src/index"

const HEADER =
  "customer_id,customer_name,bank_code,branch_code,account_type,account_number,account_holder_kana"
const LINE = "AA01,株式会社あおば映像,0000,001,1,0012345,ｶ)ｱｵﾊﾞｴｲｿﾞｳ"
const CUSTOMER: Customer = {
  customer_id: "AA01",
  customer_name: "株式会社あおば映像",
  bank_code: "0000",
  branch_code: "001",
  account_type: "1",
  account_number: "0012345",
  account_holder_kana: "ｶ)ｱｵﾊﾞｴｲｿﾞｳ",
}
const INVOICE = {
  issuer: "株式会社あおば映像",
  bank_code: "0000",
  branch_code: "001",
  account_type: "1",
  account_number: "0012345",
  account_holder_kana: "ｶ)ｱｵﾊﾞｴｲｿﾞｳ",
}

const bytes = (text: string) => new TextEncoder().encode(text)
const parse = (...lines: string[]) => parseCustomers(bytes([HEADER, ...lines].join("\n")))

function refuses(call: () => unknown, message: string | RegExp): void {
  assert.throws(call, (error) => {
    assert(error instanceof ValidationError, String(error))
    if (typeof message === "string") assert.equal(error.message, message)
    else assert.match(error.message, message)
    return true
  })
}

test("BOM付きのUTF-8を読み、コードと口座番号の先頭の0を保つ", () => {
  const content = bytes(`\ufeff${HEADER}\r\n${LINE}\r\n`)
  assert.deepEqual([...content.subarray(0, 3)], [0xef, 0xbb, 0xbf])
  assert.deepEqual(parseCustomers(content), [CUSTOMER])
  assert.deepEqual(parseCustomers(Buffer.from(content)), [CUSTOMER])
})

test("CP932の日本語の見出しと、Windowsの拡張文字を読む", () => {
  // Pythonの cp932 で作ったCSV。「㈱髙﨑①～－Ⅲ」と、改行を含む備考がある。
  const content = Buffer.from(
    "jNqLcYNSgVuDaCyTb5helryPzCyL4Jdai0CK1oNSgVuDaCyTWJXcg1KBW4NoLInIltosjPuNwJTUjYYsjPuNwJa8i2CB" +
      "aYNKg2mBaiyU9Y1sDQowMDAxLIqUjq6J747QgqCCqILOiWaRnCyCT4JPgk+CTyyCT4JPglAslYGSypdhi+AsglCCUYJS" +
      "glOCVCyDSoFqg0GDSYNvg0eDQ4Ndg0Usim2URo3PDQowMDAyLIeK7uDtlYdAgWCBfIdWLDAwMDAsMDAyLJOWjcAsNDIs" +
      "tinAtru3LCKVoZCUjXOCzA0KlPWNbCwggXWO0JPggXYiDQo=",
    "base64"
  )
  assert.deepEqual(parseCustomers(content), [
    { ...CUSTOMER, customer_id: "0001" },
    {
      customer_id: "0002",
      customer_name: "㈱髙﨑①～－Ⅲ",
      bank_code: "0000",
      branch_code: "002",
      account_type: "2",
      account_number: "0000042",
      account_holder_kana: "ｶ)ﾀｶｻｷ",
    },
  ])
})

test("見出しの別名・列の順序・余分な列を受け付け、値を全銀の形にそろえる", () => {
  const read = (text: string) => parseCustomers(bytes(text))[0]
  assert.deepEqual(
    read(
      "備考, 口座名義 ,口座番号,口座種別,支店番号,銀行コード,取引先名,ＣＵＳＴＯＭＥＲ＿ＩＤ\n" +
        "x,カ）アオバエイゾウ, １２３４５ ,普通,００１,００００, 株式会社あおば映像 ,AA01"
    ),
    CUSTOMER
  )
  const kana = read(
    "顧客ID,顧客名,銀行コード,支店コード,口座種別,口座番号,口座名義カナ\n" +
      "A1,株式会社　カナ,0000,001,普通,0012345,カ）カナ　ａ\n"
  )
  assert.equal(kana?.account_holder_kana, "ｶ)ｶﾅ A")
  // 会社名は、照合で比べるまで原文のまま残す。
  assert.equal(kana?.customer_name, "株式会社　カナ")
  for (const [label, code] of [
    ["普通", "1"],
    ["当座預金", "2"],
    ["貯蓄", "4"],
    ["その他", "9"],
    ["２", "2"],
  ] as const) {
    assert.equal(parse(LINE.replace(",1,", `,${label},`))[0]?.account_type, code)
  }
})

test("検証用の顧客マスターを読める", () => {
  const customers = parseCustomers(
    readFileSync(new URL("../../../examples/customers.demo.csv", import.meta.url))
  )
  assert.deepEqual(
    customers.map(({ customer_id }) => customer_id),
    ["DEMO-001", "DEMO-002", "DEMO-003"]
  )
})

test("番号をそろえたうえで同じ顧客・口座の重複を断り、別の口座は残す", () => {
  refuses(
    () => parse(LINE, LINE.replace("0012345", "12345")),
    "顧客マスターCSVの3行目は、同じ顧客・口座と重複しています。"
  )
  const rows = parse(LINE, LINE.replace("AA01", "AA02"), LINE.replace("0012345", "42"))
  assert.deepEqual(
    rows.map(({ customer_id, account_number }) => [customer_id, account_number]),
    [
      ["AA01", "0012345"],
      ["AA02", "0012345"],
      ["AA01", "0000042"],
    ]
  )
  assert.equal(matchCustomer(INVOICE, rows).status, "ambiguous")
  // 銀行・支店・種目のどれか1つでも違えば、別の口座として残す。
  const accounts = [LINE, LINE.replace("0000", "0001"), LINE.replace("001,1", "002,1")]
  assert.equal(parse(...accounts, LINE.replace(",1,", ",2,")).length, 4)
})

test("必要な見出しの不足と重複を、日本語の列名で示す", () => {
  for (const [header, title] of [
    [HEADER.replace("account_number,", ""), "口座番号"],
    [`${HEADER},口座名義`, "口座名義カナ"],
    [`${HEADER},Bank_Code`, "銀行コード"],
    ["", "顧客ID"],
  ] as const) {
    refuses(
      () => parseCustomers(bytes(`${header}\n${LINE}\n`)),
      `顧客マスターCSVの「${title}」列を1つ指定してください。`
    )
  }
})

test("空欄・無効な値・列数の違いを、行番号とともに示す", () => {
  const blank = "顧客マスターCSVの2行目に空欄または無効な文字があります。"
  for (const [line, message] of [
    [LINE.replace("AA01", ""), blank],
    [LINE.replace("AA01", "　"), blank],
    [LINE.replace("あおば", "あ\u200bおば"), blank],
    [LINE.replace("あおば", "あ\u00a0おば"), blank],
    [LINE.replace("あおば", "あ\tおば"), blank],
    [LINE.replace("AA01", "\ufeffAA01"), blank],
    [LINE.replace("0012345", "1e2"), /2行目の口座番号は数字1〜7桁/],
    [LINE.replace("0012345", "12345678"), /2行目の口座番号は数字1〜7桁/],
    [LINE.replace("0000", "00"), /2行目。振込先の銀行コードは半角数字4桁/],
    [LINE.replace("001,1,", "001,3,"), /2行目。振込先の預金種目は/],
    [LINE.replace("ｶ)ｱｵﾊﾞｴｲｿﾞｳ", "漢字のみ"), /2行目。受取人名義は左詰めで/],
    [LINE.replace("ｶ)ｱｵﾊﾞｴｲｿﾞｳ", "①"), /半角カナ/],
    [LINE.replace("ｶ)ｱｵﾊﾞｴｲｿﾞｳ", "ｱ".repeat(31)), /30バイト以内/],
    [`${LINE},余分な列`, "顧客マスターCSVの2行目の列数を確認してください。"],
    ["AA01", "顧客マスターCSVの2行目の列数を確認してください。"],
  ] as const) {
    refuses(() => parse(line), message)
  }
})

test("空の行を飛ばし、引用符の中の改行も行番号に数える", () => {
  assert.deepEqual(parse("", "  ,", ",,,,,,", "　,　", LINE, ""), [CUSTOMER])
  refuses(() => parse("", "  ,", LINE.replace("0012345", "x")), /4行目の口座番号/)
  const lines = [`${HEADER},memo`, `${LINE},"1\r\n2\r3\n4"`, `${LINE.replace("AA01", "")},x`]
  refuses(() => parseCustomers(bytes(lines.join("\n"))), /6行目に空欄/)
})

test("読めない文字コード、振込先のないファイル、壊れた引用符を断る", () => {
  const encoding = "顧客マスターCSVはUTF-8またはCP932で保存してください。"
  for (const [content, message] of [
    [new Uint8Array(), "顧客マスターCSVを選択してください。"],
    [bytes(`${HEADER}\r\n`), "顧客マスターCSVに振込先の行がありません。"],
    [Buffer.from(`\ufeff${HEADER}\r\n${LINE}`, "utf16le"), encoding],
    [bytes(`${HEADER}\r\n${LINE}\0`), encoding],
    [Uint8Array.of(0xff, 0xff), encoding],
    [Uint8Array.of(0x81), encoding],
    [bytes(`${HEADER}\r\n"${LINE}`), "顧客マスターCSVの2行目付近の形式を確認してください。"],
    [bytes(`"${HEADER}`), "顧客マスターCSVの1行目付近の形式を確認してください。"],
  ] as const) {
    refuses(() => parseCustomers(content), message)
  }
})

test("口座番号は1〜7桁の数字だけを7桁にそろえる", () => {
  assert.equal(normalizeAccountNumber(" １２３４５ "), "0012345")
  assert.equal(normalizeAccountNumber("0"), "0000000")
  assert.equal(normalizeAccountNumber("1234567"), "1234567")
  for (const value of [
    null,
    undefined,
    12345,
    "",
    " ",
    "①",
    "0-12345",
    "12345678",
    "1e3",
    "+123",
    "12 3",
    "12\n3",
    "١٢٣",
  ]) {
    assert.equal(normalizeAccountNumber(value), null, JSON.stringify(value))
  }
})

test("名称は、字幅・空白・法人格の略記の差だけを同じとみなす", () => {
  for (const [a, b] of [
    ["㈱見本商事", "株式会社 見本商事"],
    ["（株）見本商事", "株式会社見本商事"],
    ["見本商事㈱", "見本商事　株式会社"],
    ["(有)見本", "有限会社見本"],
    ["㈲見本", "有限会社見本"],
    ["(同)見本", "合同会社見本"],
    ["見本（名）", "見本合名会社"],
    ["(資)見本", "合資会社見本"],
    ["ＡＢＣ商会", "ABC商会"],
    ["ﾐﾎﾝ商会", "ミホン商会"],
  ] as const) {
    assert.equal(nameKey(a), nameKey(b), a)
  }
  for (const [a, b] of [
    ["㈱見本商事", "見本商事㈱"],
    ["㈱見本商事", "㈲見本商事"],
    ["㈱見本商事", "見本商事"],
    ["ABC商会", "abc商会"],
    ["ジャパン", "ジヤパン"],
    ["①商会", "1商会"],
  ] as const) {
    assert.notEqual(nameKey(a), nameKey(b), a)
  }
})

test("口座名義のカナは、小書き・英字の大小・略号の差も同じとみなす", () => {
  for (const [a, b] of [
    ["ｶ)ﾐﾎﾝ", "カブシキガイシャ ミホン"],
    ["ﾐﾎﾝ(ｶ", "ミホン（カ）"],
    ["ﾕ)ﾐﾎﾝ", "ユウゲンガイシャミホン"],
    ["ﾄﾞ)ﾐﾎﾝ", "ゴウドウガイシヤミホン"],
    ["ﾂﾊﾞｻｼﾞﾖｳﾎｳ", "ツバサジョウホウ"],
    ["abcﾐﾎﾝ", "ＡＢＣミホン"],
  ] as const) {
    assert.equal(nameKey(a, true), nameKey(b, true), a)
  }
  assert.notEqual(nameKey("ｶ)ﾐﾎﾝ", true), nameKey("ﾐﾎﾝ(ｶ", true))
  assert.notEqual(nameKey("ｶ)ﾐﾎﾝ", true), nameKey("ｶ)ﾐﾎﾞﾝ", true))
  assert.notEqual(nameKey("株式会社見本", true), nameKey("ｶ)ﾐﾎﾝ", true))
})

test("口座番号だけでなく、銀行・支店・種目もそろう1件を選ぶ", () => {
  const others = [
    { ...CUSTOMER, customer_id: "AA02", branch_code: "002" },
    { ...CUSTOMER, customer_id: "AA03", account_number: "0012346" },
  ]
  assert.deepEqual(matchCustomer(INVOICE, [...others, CUSTOMER]), {
    status: "matched",
    message: "振込口座と名称が顧客マスターに一致しました。",
    customer: CUSTOMER,
  })
  // どの行の口座か決められないときは、候補を示さない。
  assert.deepEqual(matchCustomer({ ...INVOICE, branch_code: "009" }, [CUSTOMER, ...others]), {
    status: "mismatch",
    message: "同じ口座番号はありますが、銀行・支店・預金種目の組み合わせが一致しません。",
    customer: null,
  })
})

test("表記ゆれだけなら、登録名義を使えるようにする", () => {
  const match = matchCustomer(
    {
      ...INVOICE,
      issuer: "㈱あおば 映像",
      account_holder_kana: "（カ）アオバ　エイゾウ",
      account_number: "１２３４５",
      account_type: "普通預金",
      bank_code: "００００",
    },
    [CUSTOMER]
  )
  assert.equal(match.status, "normalized")
  assert.equal(match.customer?.account_holder_kana, INVOICE.account_holder_kana)

  const customer = {
    ...CUSTOMER,
    customer_name: "株式会社つばさ情報",
    account_holder_kana: "ｶ)ﾂﾊﾞｻｼﾞﾖｳﾎｳ",
  }
  const invoice = { ...INVOICE, issuer: "株式会社つばさ情報" }
  const status = (account_holder_kana: string) =>
    matchCustomer({ ...invoice, account_holder_kana }, [customer]).status
  assert.equal(status("株式会社つばさ情報"), "mismatch")
  assert.equal(status("カブシキガイシャ ツバサジョウホウ"), "normalized")
})

test("法人格の種別と位置の違いを、同じ会社とみなさない", () => {
  for (const issuer of ["合同会社あおば映像", "あおば映像株式会社", "あおば映像"]) {
    assert.deepEqual(matchCustomer({ ...INVOICE, issuer }, [CUSTOMER]), {
      status: "mismatch",
      message: "請求元が顧客マスターと一致しません。",
      customer: CUSTOMER,
    })
  }
})

test("照合できない理由と、直す項目を示す", () => {
  const both = { bank_code: "0001", branch_code: "091", account_type: "2" }
  for (const [changes, status, message] of [
    [{ account_number: "0012346" }, "unknown", "顧客マスターに同じ口座番号がありません。"],
    [{ account_number: 12345 }, "missing", "照合には数字1〜7桁の口座番号が必要です。"],
    [{ branch_code: null }, "missing", "照合に必要な支店コードを確認してください。"],
    [{ account_type: "" }, "missing", "照合に必要な預金種目を確認してください。"],
    [
      { bank_code: " ", branch_code: 1, account_type: undefined },
      "missing",
      "照合に必要な銀行コード・支店コード・預金種目を確認してください。",
    ],
    [
      { branch_code: "091" },
      "mismatch",
      "口座番号は同じですが、支店コードが顧客マスターと一致しません。",
    ],
    [
      both,
      "mismatch",
      "口座番号は同じですが、銀行コード・支店コード・預金種目が顧客マスターと一致しません。",
    ],
    [{ issuer: null }, "missing", "照合に必要な請求元を確認してください。"],
    [{ account_holder_kana: null }, "missing", "照合に必要な口座名義を確認してください。"],
    [
      { issuer: "", account_holder_kana: " " },
      "missing",
      "照合に必要な請求元・口座名義を確認してください。",
    ],
    [{ account_holder_kana: "ｶ)ﾁﾊﾞｴｲｿﾞｳ" }, "mismatch", "口座名義が顧客マスターと一致しません。"],
    [
      { issuer: "別会社", account_holder_kana: "ﾍﾞﾂ" },
      "mismatch",
      "請求元・口座名義が顧客マスターと一致しません。",
    ],
  ] satisfies [Data, Match["status"], string][]) {
    const match = matchCustomer({ ...INVOICE, ...changes }, [CUSTOMER])
    assert.deepEqual([match.status, match.message], [status, message])
  }
  assert.equal(matchCustomer({}, [CUSTOMER]).status, "missing")
  assert.equal(matchCustomer(INVOICE, []).status, "unknown")
})

test("同じ口座が複数行にあれば、名称が合う行があっても選ばない", () => {
  const duplicate = { ...CUSTOMER, customer_id: "AA02", customer_name: "株式会社ほし映像" }
  assert.deepEqual(matchCustomer(INVOICE, [CUSTOMER, duplicate]), {
    status: "ambiguous",
    message: "同じ振込口座が顧客マスターの複数行に登録されています。",
    customer: null,
  })
})
