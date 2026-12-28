import type { Client, Summary } from "@invoice/schemas"
import { describe, expect, test, vi } from "vitest"

import { api } from "@/lib/api"
import { displayValue, parseDay, parseNumber, yen } from "@/lib/format"
import { resolveEntries, sortOut } from "@/lib/import"
import {
  DEFAULT_VIEW,
  exportCheck,
  groupRows,
  nextSort,
  rowNames,
  searchRows,
  selectedRows,
  visibleRows,
} from "@/lib/list"
import { identifyPdf, readUtf8 } from "@/lib/pdf"
import { extraFields, fieldKind, tableRows } from "@/lib/schema"

const SENDER = {
  client_code: "1234567890",
  name_kana: "ｶ)ｶｸｳ",
  bank_code: "0001",
  branch_code: "001",
  account_type: "1",
  account_number: "0000001",
}
const KAKUU: Client = {
  id: 1,
  name: "架空商事株式会社",
  aliases: [],
  sender: SENDER,
  revision: 4,
}
const MIHON: Client = { ...KAKUU, id: 2, name: "株式会社見本商事", sender: null }

function row(id: number, change: Partial<Summary> = {}): Summary {
  return {
    id,
    filename: `${id}.pdf`,
    status: "draft",
    can_restore_exported: false,
    revision: 1,
    pages: 1,
    provider: "手入力",
    match_status: "missing",
    recipient: null,
    client_id: KAKUU.id,
    client_name: KAKUU.name,
    issuer: null,
    invoice_number: null,
    issued_on: null,
    due_on: null,
    total: null,
    amount: null,
    batch_id: null,
    ...change,
  }
}

test("日付は年から入力し、全角・閏日・空欄と不正な日付を区別する", () => {
  expect(parseDay("２０２８０２２９")).toBe("2028-02-29")
  expect(parseDay(" 2028/2/9 ")).toBe("2028-02-09")
  expect(parseDay("2028-02-09")).toBe("2028-02-09")
  expect(parseDay("　")).toBe("")
  for (const value of [
    "20270229",
    "20280431",
    "20281301",
    "20280200",
    "2028",
    "02/09/2028",
    "00000101",
  ]) {
    expect(parseDay(value)).toBeNull()
  }
})

describe("金額と数値", () => {
  test("空欄と0円、マイナスを区別する", () => {
    expect([yen(null), yen(0), yen(-200), yen(1234567)]).toEqual([
      "金額未入力",
      "¥0",
      "−¥200",
      "¥1,234,567",
    ])
    expect(displayValue("total", 0)).toBe("0")
    expect(displayValue("total", null)).toBe("—")
    expect(displayValue("tax_included", false)).toBe("税抜")
  })

  test.each([
    ["１２，３４５", 12345],
    ["¥1,000", 1000],
    ["−300", -300],
    ["", null],
    ["12円", NaN],
    ["1.5", NaN],
    ["1e5", NaN],
  ])("整数の入力 %s", (text, expected) => {
    expect(parseNumber(text, true)).toBe(expected)
  })

  test("数量と単価は小数を受け付ける", () => {
    expect(parseNumber("１．５", false)).toBe(1.5)
  })
})

describe("一覧", () => {
  test("昇順、降順、取り込み順を切り替え、空欄は末尾に置く", () => {
    const rows = [row(3, { total: 50 }), row(2), row(1, { total: 9 })]
    const ids = (sort: typeof DEFAULT_VIEW.sort) =>
      visibleRows(rows, { ...DEFAULT_VIEW, sort }).map(({ id }) => id)
    const up = nextSort(null, "total")
    const down = nextSort(up, "total")
    expect([ids(up), ids(down), ids(nextSort(down, "total"))]).toEqual([
      [1, 3, 2],
      [3, 1, 2],
      [3, 2, 1],
    ])
    expect(nextSort(down, "issuer")).toEqual({ key: "issuer", descending: false })
  })

  test("選んだ時と版が違う請求書は対象から外し、状態では外さない", () => {
    const rows = [
      row(1, { status: "approved", revision: 2 }),
      row(2, { status: "approved", revision: 3 }),
      row(3, { status: "exported", revision: 2 }),
      row(4, { status: "draft", revision: 2 }),
    ]
    const selection = new Map([1, 2, 3, 4].map((id) => [id, 2]))
    expect(selectedRows(rows, selection).map(({ id }) => id)).toEqual([1, 3, 4])
  })
})

describe("請求先", () => {
  const mihon = { client_id: MIHON.id, client_name: MIHON.name }
  const unassigned = { client_id: null, client_name: null, recipient: "未登録の会社 御中" }

  test("未分類を先頭にして会社ごとにまとめ、並べ替えは会社の中で行う", () => {
    const rows = [
      row(1, { ...mihon, total: 10 }),
      row(2, { total: 30 }),
      row(3, { ...unassigned, total: 20 }),
      row(4, { total: 5 }),
    ]
    expect(groupRows(rows).map(({ id, name, rows }) => [id, name, rows.length])).toEqual([
      [null, "未分類", 1],
      [KAKUU.id, KAKUU.name, 2],
      [MIHON.id, MIHON.name, 1],
    ])
    const sort = { key: "total", descending: false } as const
    expect(visibleRows(rows, { ...DEFAULT_VIEW, sort }).map(({ id }) => id)).toEqual([3, 4, 2, 1])
  })

  test("会社と未分類で絞り込み、登録名と請求書の宛名のどちらでも探せる", () => {
    const rows = [row(1, mihon), row(2), row(3, unassigned)]
    const ids = (change: Partial<typeof DEFAULT_VIEW>) =>
      searchRows(rows, { ...DEFAULT_VIEW, ...change }).map(({ id }) => id)
    expect(ids({ client: MIHON.id })).toEqual([1])
    expect(ids({ client: null })).toEqual([3])
    expect(ids({ query: "見本商事" })).toEqual([1])
    expect(ids({ query: "未登録の会社" })).toEqual([3])
  })

  test("請求元と番号が同じ請求書を、請求先か取り込み番号で読み分ける", () => {
    const same = { issuer: "株式会社サンプル", invoice_number: "A-1" }
    const rows = [
      row(1, same),
      row(2, { ...same, ...mihon }),
      row(3, { ...same, ...unassigned }),
      row(4, { ...same, ...mihon }),
      row(5),
    ]
    expect([...rowNames(rows).values()]).toEqual([
      { name: "株式会社サンプル　A-1　架空商事株式会社", duplicate: false },
      { name: "株式会社サンプル　A-1　株式会社見本商事　#2", duplicate: true },
      { name: "株式会社サンプル　A-1　未分類 未登録の会社 御中", duplicate: false },
      { name: "株式会社サンプル　A-1　株式会社見本商事　#4", duplicate: true },
      { name: "5.pdf　番号なし　架空商事株式会社", duplicate: false },
    ])
  })

  test("全銀出力は、依頼人を登録した1社の確認済みか出力済みだけを通す", () => {
    const approved = { status: "approved" } as const
    const check = (...rows: Summary[]) => exportCheck(rows, [KAKUU, MIHON])
    expect(check(row(1, approved), row(2, { status: "exported" }))).toEqual({ payer: KAKUU })
    expect(
      [
        [],
        [row(1, approved), row(2, { ...approved, ...unassigned })],
        [row(1, approved), row(2, { ...approved, ...mihon })],
        [row(1, approved), row(2)],
        [row(1, { status: "paid" })],
        [row(1), row(2, { status: "paid" })],
        [row(1, { ...approved, client_id: 9 })],
      ].map((rows) => check(...rows).problem)
    ).toEqual([
      "請求書を選択してください。",
      "未分類の請求書があるため、全銀出力できません。",
      "全銀出力は1社ずつです。他社のチェックを外してください。",
      "要確認の請求書があるため、全銀出力できません。",
      "支払い済みの請求書があるため、全銀出力できません。",
      "要確認・支払い済みの請求書があるため、全銀出力できません。",
      "請求先の設定を確認できません。一覧を更新してください。",
    ])
    // 依頼人は、ほかの会社のもので補わない。
    expect(check(row(1, { ...approved, ...mihon }))).toEqual({
      problem: "株式会社見本商事の依頼人が未設定です。",
      unset: MIHON,
    })
  })
})

describe("スキーマ", () => {
  test("型から入力欄を決め、独自の項目を見つける", () => {
    expect(fieldKind("due_on", { type: ["string", "null"] })).toBe("date")
    expect(fieldKind("tax_included", { type: ["boolean", "null"] })).toBe("choice")
    expect(fieldKind("tags", { type: "array" })).toBe("json")
    expect(extraFields({ properties: { total: {}, project: {} } })).toEqual(["project"])
  })

  test("表の列にない値があるときは、落とさずにJSONで編集する", () => {
    const spec = { items: { properties: { amount: { type: "integer" } } } }
    expect(tableRows([{ amount: 1 }], spec)?.rows).toEqual([{ amount: 1 }])
    expect(tableRows([{ amount: 1, memo: "値引き" }], spec)).toBeNull()
    expect(tableRows("なし", spec)).toBeNull()
    expect(tableRows([{}], { items: { properties: { amount: {} } } })).toBeNull()
  })
})

describe("PDFの選択", () => {
  test("PDFの内容からハッシュを求め、隠しファイルとPDF以外を除く", async () => {
    const file = new File(["%PDF-1.7"], "a.pdf")
    expect(await identifyPdf({ file, relative: "2月/a.pdf" })).toEqual({
      relative: "2月/a.pdf",
      size: 8,
      digest: "86edbaa24831badfa0a8b04bb410141e2ee4182b6d0014493fe262a7a331c20b",
    })
    expect(await identifyPdf({ file, relative: ".trash/a.pdf" })).toBeNull()
    expect(await identifyPdf({ file, relative: "a.txt" })).toBeNull()
    expect(await identifyPdf({ file: new File([], "b.pdf"), relative: "b.pdf" })).toEqual({
      relative: "b.pdf",
      error: "PDFは空でない25MB以内のファイルを選択してください。",
    })
  })

  test("同じ内容は1件にまとめ、対象外の理由を残す", () => {
    const file = { path: "/原本/a.pdf", digest: "1" }
    expect(
      sortOut([
        { relative: "a.pdf", ...file },
        { relative: "写し.pdf", ...file },
        { relative: "b.pdf", error: "見つかりません。" },
      ])
    ).toEqual({
      ready: [{ relative: "a.pdf", ...file }],
      excluded: [
        { relative: "写し.pdf", reason: "同じ内容を選択済みです。" },
        { relative: "b.pdf", reason: "見つかりません。" },
      ],
    })
  })

  test("多数のPDFは100件ずつ照合する", async () => {
    const resolve = vi.spyOn(api, "resolve").mockResolvedValue({ files: [] })
    const entries = Array.from({ length: 250 }, (_, index) => ({
      relative: `${index}.pdf`,
      size: 1,
      digest: String(index),
    }))
    await resolveEntries("/原本", entries)
    expect(resolve.mock.calls.map(([, chunk]) => chunk.length)).toEqual([100, 100, 50])
  })

  test("UTF-8でないファイルは文字化けさせずに断る", async () => {
    await expect(readUtf8(new File([new Uint8Array([0x90, 0xbf])], "抽出.json"))).rejects.toThrow(
      "抽出.json を読み込めません。"
    )
  })
})
