/** スキーマは請求書ごとに保存されるため、以前に取り込んだものも同じ結果で検査できることを確かめる。 */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { ValidationError } from "../src/index"
import { blankData, loadSchema, parseData, parseSchema, validate } from "../src/server"

const DEFAULT = fileURLToPath(
  new URL(
    "../../../.agents/skills/invoice-structure/references/invoice.schema.json",
    import.meta.url
  )
)
const UNREADABLE = "JSON Schemaを読み込めません。内容を確認してください。"
const REFERENCE = "スキーマ内の参照先や循環する定義を確認してください。"
const LOCAL_ONLY = "スキーマの参照は同一ファイル内に限定してください。"
const ROOT = "スキーマのルートには type=object と properties が必要です。"
const SIZE = "抽出結果のサイズまたは数値を確認してください。"

const ITEM = {
  description: "撮影費",
  period: "12月",
  quantity: 1,
  unit_price: 1000,
  amount: 1000,
  tax_included: false,
  tax_rate: 10,
  page: 2,
}
const TAX = [
  { rate: 10, base: 1000, tax: 100 },
  { rate: 8, base: 0, tax: null },
]

function refuses(call: () => unknown, message: string | RegExp): void {
  assert.throws(call, (error) => {
    assert(error instanceof ValidationError, String(error))
    if (typeof message === "string") assert.equal(error.message, message)
    else assert.match(error.message, message)
    return true
  })
}

/** aの定義だけを変えたスキーマ。rest でルートの項目を足す。 */
function only(a: unknown, rest: object = {}) {
  return parseSchema(JSON.stringify({ type: "object", properties: { a }, ...rest }))
}

function accepts(schema: object, a: unknown): boolean {
  try {
    validate({ a }, schema)
    return true
  } catch (error) {
    assert(error instanceof ValidationError, String(error))
    return false
  }
}

/** 以前の検査で確かめた合否と、同じ結果になる。 */
function judges(schema: object, valid: readonly unknown[], invalid: readonly unknown[]): void {
  for (const a of valid) assert(accepts(schema, a), `拒否した: ${JSON.stringify([schema, a])}`)
  for (const a of invalid) assert(!accepts(schema, a), `受理した: ${JSON.stringify([schema, a])}`)
}

test("既定のスキーマで、空の請求書を作って検査できる", () => {
  const schema = loadSchema(DEFAULT)
  const blank = blankData(schema)
  assert.deepEqual(Object.keys(blank), schema.required)
  assert.deepEqual([blank.items, blank.tax_breakdown], [[], []])
  assert(
    Object.entries(blank).every(([key, value]) =>
      ["items", "tax_breakdown"].includes(key) ? true : value === null
    )
  )
  validate({ ...blank, items: [ITEM], tax_breakdown: TAX }, schema)
})

test("既定のスキーマで、明細・日付・金額の不備がある場所を示す", () => {
  const schema = loadSchema(DEFAULT)
  const valid = { ...blankData(schema), items: [ITEM], tax_breakdown: TAX }
  const { rate, base } = { rate: 10, base: 1000 }
  for (const [changes, message] of [
    [
      { items: [{ ...ITEM, amount: "1000" }] },
      "items.0.amount が指定スキーマに合いません（type）。",
    ],
    [{ items: [ITEM, { ...ITEM, tax_included: 1 }] }, /^items\.1\.tax_included が.*（type）/],
    [{ tax_breakdown: [{ rate, base }] }, /^tax_breakdown\.0 が.*（required）/],
    [{ items: [{ ...ITEM, memo: "" }] }, /^items\.0 が.*（additionalProperties）/],
    [{ memo: "" }, "請求書 が指定スキーマに合いません（additionalProperties）。"],
    [{ account_type: "3" }, "account_type が指定スキーマに合いません（enum）。"],
    [{ total: 1000.5 }, "total が指定スキーマに合いません（type）。"],
    [{ total: Infinity }, /金額は12桁以内の整数/],
    [{ total: true }, "total が指定スキーマに合いません（type）。"],
    [{ issued_on: "2026-02-29" }, /実在する日付/],
    [{ due_on: "20261231" }, /実在する日付/],
    [{ due_on: "" }, /実在する日付/],
    [{ total: 1_000_000_000_000 }, /金額は12桁以内の整数/],
  ] as const) {
    refuses(() => validate({ ...valid, ...changes }, schema), message)
  }
  refuses(() => validate({}, schema), "請求書 が指定スキーマに合いません（required）。")
  validate({ ...valid, issued_on: "2028-02-29", total: 999_999_999_999, tax: -1 }, schema)
})

test("独自の項目を足したスキーマを使える", () => {
  const base = loadSchema(DEFAULT)
  const schema = parseSchema(
    JSON.stringify({
      ...base,
      properties: { ...base.properties, cost_center: { title: "部門", type: "string" } },
      required: [...(base.required ?? []), "cost_center"],
    })
  )
  validate({ ...blankData(base), cost_center: "経理" }, schema)
  refuses(() => validate(blankData(base), schema), /^請求書 が.*（required）/)
  refuses(() => blankData(schema), "cost_center が指定スキーマに合いません（type）。")
})

test("空の請求書は、配列だけを空にし、定義のない必須項目もnullにする", () => {
  assert.deepEqual(blankData(only(true, { required: ["a"] })), { a: null })
  assert.deepEqual(blankData(only({ type: "array" }, { required: ["a"] })), { a: [] })
  assert.deepEqual(blankData(only({ type: ["array", "null"] }, { required: ["a"] })), { a: null })
  assert.deepEqual(blankData(only(true, { required: ["constructor", "b"] })), {
    constructor: null,
    b: null,
  })
  assert.deepEqual(blankData(only({ type: "string" })), {})
  refuses(
    () => blankData(only(false, { required: ["a"] })),
    "a は指定スキーマで使用できない項目です。"
  )
})

test("日付と金額は、スキーマが許す値でも検査する", () => {
  const schema = parseSchema('{"type": "object", "properties": {"total": true}}')
  for (const key of ["issued_on", "due_on"]) {
    validate({ [key]: null }, schema)
    validate({ [key]: "2026-12-31" }, schema)
    for (const value of ["2026-2-1", "2026-02-30", "0000-01-01", 20261231, false, []]) {
      refuses(
        () => validate({ [key]: value }, schema),
        "発行日・支払期限は実在する日付をYYYY-MM-DD形式で入力してください。"
      )
    }
  }
  for (const key of ["subtotal", "tax", "total"]) {
    for (const value of [null, 0, -999_999_999_999, 999_999_999_999]) {
      validate({ [key]: value }, schema)
    }
    for (const value of [1_000_000_000_000, -1_000_000_000_000, 0.5, "1000", true, NaN, []]) {
      refuses(() => validate({ [key]: value }, schema), "金額は12桁以内の整数で入力してください。")
    }
  }
})

test("読めないスキーマと、ルートの不備を分けて示す", () => {
  for (const text of [
    "",
    "{",
    "undefined",
    '\ufeff{"type": "object", "properties": {"a": true}}',
    '{"type": "object", "properties": {"a": {"type": "未知"}}}',
    '{"type": "object", "properties": {"a": {"minimum": "1"}}}',
    '{"type": "object", "properties": {"a": {"pattern": "("}}}',
    '{"type": "object", "properties": {"a": 1}}',
    '{"type": "object", "properties": [1]}',
    '{"type": "object", "properties": {"a": true}, "required": "a"}',
    '{"type": "object", "properties": {"a": true}, "required": ["a", "a"]}',
    `{"type": "object", "properties": {"a": ${'{"not":'.repeat(20_000)}{}${"}".repeat(20_000)}}}`,
  ]) {
    refuses(() => parseSchema(text), UNREADABLE)
  }
  for (const text of [
    "null",
    "[]",
    '"object"',
    "{}",
    '{"type": "object"}',
    '{"type": "object", "properties": {}}',
    '{"type": "object", "properties": []}',
    '{"type": "object", "properties": null}',
    '{"type": ["object"], "properties": {"a": true}}',
    '{"properties": {"a": true}}',
  ]) {
    refuses(() => parseSchema(text), ROOT)
  }
})

test("ほかのファイルやURLへの参照を、どの階層にあっても断る", () => {
  for (const reference of [
    { $ref: "https://example.invalid/schema" },
    { $ref: "file:///etc/hosts" },
    { $ref: "other.json#/a" },
    { $ref: "" },
    { $ref: 1 },
    { $dynamicRef: "https://example.invalid/#a" },
  ]) {
    refuses(() => only(reference), LOCAL_ONLY)
    refuses(() => only({ items: { anyOf: [true, reference] } }), LOCAL_ONLY)
    refuses(() => only(true, { $defs: { 未使用: reference } }), LOCAL_ONLY)
  }
})

test("同じファイルの中の参照と、入れ子の参照をたどる", () => {
  const defs = {
    $defs: {
      "名/前": { type: "string", minLength: 2 },
      amount: { $anchor: "yen", type: "integer" },
      tree: {
        type: "object",
        properties: { name: { type: "string" }, next: { $ref: "#/$defs/tree" } },
        additionalProperties: false,
      },
    },
  }
  const name = only({ $ref: "#/$defs/名~1前" }, defs)
  assert.deepEqual(
    [accepts(name, "見本"), accepts(name, "見"), accepts(name, 1)],
    [true, false, false]
  )
  const amount = only({ $ref: "#yen", minimum: 10 }, defs)
  assert.deepEqual(
    [accepts(amount, 10), accepts(amount, 9), accepts(amount, "10")],
    [true, false, false]
  )
  const tree = only({ $ref: "#/$defs/tree" }, defs)
  assert.equal(accepts(tree, { name: "a", next: { name: "b", next: {} } }), true)
  refuses(
    () => validate({ a: { next: { next: { name: 1 } } } }, tree),
    "a.next.next.name が指定スキーマに合いません（type）。"
  )
  const root = only({ $ref: "#" }, { additionalProperties: false })
  assert.deepEqual([accepts(root, { a: { a: {} } }), accepts(root, { b: 1 })], [true, false])
})

test("参照先を、独自の項目・符号化した名前・$idのある定義の中でも見つける", () => {
  const text = { type: "string", nullable: true }
  const rest = {
    $defs: {
      "税率10%": text,
      値: { const: text },
      t: { type: "integer" },
      行: { $id: "row", $ref: "#/$defs/t", $defs: { t: text } },
      列: { $id: "column", $ref: "#t", $defs: { t: { $anchor: "t", ...text } } },
    },
    独自: { 組: [1, { "a/b~1": text }] },
    // 注記の中の $id と $anchor は、重なっていても参照に影響しない。
    出典: [
      { $id: "row", $anchor: "t" },
      { $id: "row", $anchor: "t", b: 1 },
    ],
  }
  for (const $ref of [
    "#/$defs/税率10%",
    "#/$defs/%E7%A8%8E%E7%8E%8710%25",
    "#/$defs/値/const",
    "#/$defs/行",
    "#/$defs/列",
    "#/独自/組/1/a~1b~01",
  ]) {
    judges(only({ $ref }, rest), ["x"], [null, 1, text])
  }
  judges(only(rest.$defs.行, rest), ["x"], [null, 1])
  // 参照先としても使う値を、const では値として比べる。
  judges(only({ $ref: "#/$defs/値" }, rest), [text], ["x", { type: "string" }])
  // 独自の項目の中の $anchor は、名前では見つからない。
  refuses(() => only({ $ref: "#x" }, { 独自: [{ $anchor: "x" }] }), REFERENCE)
})

test("$dynamicRefは、同じ名前の$dynamicAnchorのうち外側の定義を使う", () => {
  const text = { type: "string" }
  for (const [$dynamicRef, x] of [
    ["#/$defs/x", text],
    ["#x", { $anchor: "x", ...text }],
    ["#x", { $dynamicAnchor: "x", ...text }],
  ] as const) {
    judges(only({ $dynamicRef }, { $defs: { x } }), ["x"], [1, { a: "x" }])
    const both = only({ $dynamicRef, allOf: [{ minLength: 2 }] }, { $defs: { x } })
    judges(both, ["xy"], ["x", 1])
  }
  const tree = {
    $id: "https://example.invalid/tree",
    $dynamicAnchor: "node",
    type: "object",
    properties: { 値: true, 子: { type: "array", items: { $dynamicRef: "#node" } } },
  }
  const strict = parseSchema(
    JSON.stringify({
      $id: "https://example.invalid/strict",
      $dynamicAnchor: "node",
      type: "object",
      properties: { 版: true },
      $ref: "#/$defs/tree",
      unevaluatedProperties: false,
      $defs: { tree },
    })
  )
  validate({ 版: 1, 子: [{ 値: 1, 子: [{ 版: 2 }] }] }, strict)
  refuses(
    () => validate({ 子: [{ 子: [{ 値: 1 }, { あたい: 1 }] }] }, strict),
    "子.0.子.1 が指定スキーマに合いません（unevaluatedProperties）。"
  )
})

test("参照先がない定義と、終わらない定義を断り、外部には取りにいかない", (t) => {
  const request = t.mock.method(globalThis, "fetch")
  refuses(() => only({ $ref: "#/$defs/なし" }), REFERENCE)
  refuses(() => only({ $ref: "#なし" }), REFERENCE)
  refuses(() => only({ $ref: "#/$defs/constructor" }, { $defs: {} }), REFERENCE)
  refuses(
    () =>
      only(
        { $ref: "#/$defs/a" },
        { $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } } }
      ),
    REFERENCE
  )
  refuses(
    () =>
      only(
        { $ref: "#/未知/x" },
        { 未知: { x: { properties: { b: { $id: "http://127.0.0.1:9/schema", $ref: "#/x" } } } } }
      ),
    REFERENCE
  )
  // 値の側が深すぎて、たどりきれない場合も例外を漏らさない。
  const tree = only({ $ref: "#/$defs/x" }, { $defs: { x: { items: { $ref: "#/$defs/x" } } } })
  const deep: unknown = JSON.parse("[".repeat(100_000) + "]".repeat(100_000))
  refuses(() => validate({ a: deep }, tree), REFERENCE)
  assert.equal(request.mock.callCount(), 0)
})

test("以前は無視していた宣言や注記で、結果を変えない", () => {
  for (const schema of [
    only({ type: "string" }, { $schema: "http://json-schema.org/draft-07/schema#" }),
    only({ type: "string" }, { $schema: "https://json-schema.org/draft/2020-12/schema" }),
    only({ type: "string" }, { $id: "https://example.invalid/a.json" }),
    only({ type: "string" }, { $async: true }),
    only({ type: "string", nullable: true }),
    only({ type: "string", id: "請求書番号", 独自: { 表示順: 1 }, example: null }),
    only({ type: "string", discriminator: "a", format: "独自", contentEncoding: "base64" }),
    only(
      { type: "string" },
      { dependencies: { a: ["b"] }, definitions: { x: { type: "integer" } } }
    ),
  ]) {
    assert.deepEqual([accepts(schema, "x"), accepts(schema, null)], [true, false])
  }
  // 同じ名前の項目は、宣言ではなく定義として扱う。
  const named = parseSchema(
    JSON.stringify({
      type: "object",
      properties: {
        id: { type: "integer" },
        nullable: { type: "string" },
        $schema: { type: "string" },
        $async: { type: "integer" },
      },
    })
  )
  validate({ id: 1, nullable: "a", $schema: "b", $async: 2 }, named)
  for (const wrong of [{ id: "1" }, { nullable: 1 }, { $schema: 1 }, { $async: "2" }]) {
    refuses(() => validate(wrong, named), /（type）/)
  }
})

test("const・enumの値は、宣言と同じ名前の項目も含めてそのまま比べる", () => {
  for (const name of ["nullable", "$async", "$schema", "普通の項目"]) {
    for (const value of ["x", true, null, { [name]: 1 }]) {
      // 配列やオブジェクトの中にあっても、同じように比べる。
      for (const nest of [
        (item: object) => item,
        (item: object) => [item],
        (item: object) => ({ 内側: [1, { 値: item }] }),
      ]) {
        const right = nest({ [name]: value })
        const wrong = [{}, { [name]: "別の値" }, { [name]: value, 余分: 1 }].map(nest)
        judges(only({ const: right }), [right], [...wrong, null])
        judges(only({ enum: [0, right] }), [0, right], [...wrong, null])
      }
    }
  }
  refuses(
    () => validate({ a: {} }, only({ const: { nullable: "x" } })),
    "a が指定スキーマに合いません（const）。"
  )
})

test("宣言と同じ名前の項目や定義も、その名前のまま使う", () => {
  for (const name of ["nullable", "$async", "$schema", "const"]) {
    for (const [definition, valid, invalid] of [
      [true, [1, null], []],
      [false, [], [1, null]],
      [{ type: "string" }, ["x"], [1, null]],
    ] as const) {
      const named = { [name]: definition }
      const item = (value: unknown) => ({ [name]: value })
      judges(only({ properties: named, required: [name] }), valid.map(item), [
        ...invalid.map(item),
        {},
      ])
      judges(only({ $ref: `#/$defs/${name}` }, { $defs: named }), valid, invalid)
      judges(only({ $ref: `#/definitions/${name}` }, { definitions: named }), valid, invalid)
    }
    for (const spec of [
      { dependentRequired: { [name]: ["b"] } },
      { dependentSchemas: { [name]: { required: ["b"] } } },
    ]) {
      judges(only(spec), [{}, { [name]: 1, b: 1 }], [{ [name]: 1 }])
    }
  }
  const pattern = only({ patternProperties: { nullable: { type: "string" } } })
  judges(pattern, [{}, { nullable: "x" }], [{ nullable: 1 }, { nullable: null }])
})

test("以前は無視していた宣言を、定義のどこに書いても無視する", () => {
  for (const ignored of [
    { nullable: true },
    { nullable: "x" },
    { $async: true },
    { $async: { a: 1 } },
    { $schema: "x" },
  ]) {
    const text = { type: "string", ...ignored }
    judges(only({ type: "string" }, ignored), ["x"], [null, 1])
    for (const spec of [
      text,
      { allOf: [text] },
      { anyOf: [text] },
      { oneOf: [text] },
      { not: { not: text } },
      { if: true, then: text },
      { if: text, else: false },
      { $ref: "#/$defs/x" },
    ]) {
      judges(only(spec, { $defs: { x: text } }), ["x"], [null, 1])
    }
    for (const spec of [
      { items: text },
      { prefixItems: [text] },
      { contains: text },
      { unevaluatedItems: text },
    ]) {
      judges(only(spec), [["x"]], [[null], [1]])
    }
    for (const spec of [
      { properties: { b: text } },
      { patternProperties: { b: text } },
      { additionalProperties: text },
      { unevaluatedProperties: text },
      { dependentSchemas: { b: { properties: { b: text } } } },
    ]) {
      judges(only(spec), [{ b: "x" }], [{ b: null }, { b: 1 }])
    }
  }
  refuses(() => only({ $schema: 1 }), UNREADABLE)
})

test("検査で使わない宣言も、読み込んだスキーマには残す", () => {
  const source = {
    type: "object",
    $async: true,
    properties: {
      a: { type: "string", nullable: true, $schema: "x" },
      b: { const: { nullable: 1, $async: [{ $schema: null }] } },
    },
    独自: { 表示順: ["b", "a"] },
  }
  const schema = parseSchema(JSON.stringify(source))
  validate({ a: "x", b: { nullable: 1, $async: [{ $schema: null }] } }, schema)
  assert.deepEqual(schema, source)
})

test("同じ$idでも内容の違うスキーマを取り違えず、読み込み後の変更も反映する", () => {
  const $id = "https://example.invalid/invoice.json"
  const text = only({ type: "string" }, { $id })
  const number = only({ type: "number" }, { $id })
  for (let time = 0; time < 2; time += 1) {
    assert.deepEqual([accepts(text, "1"), accepts(text, 1)], [true, false])
    assert.deepEqual([accepts(number, "1"), accepts(number, 1)], [false, true])
  }
  const changed = { type: "object", properties: { a: { type: "string" } } }
  assert.equal(accepts(changed, 1), false)
  changed.properties.a.type = "number"
  assert.equal(accepts(changed, 1), true)
  // 検査は、渡したスキーマと値を書き換えない。
  const schema = { type: "object", $schema: "x", properties: { a: { default: 1, type: "object" } } }
  const data = { a: {} }
  const before = structuredClone({ schema, data })
  validate(data, schema)
  assert.deepEqual({ schema, data }, before)
})

test("多数のスキーマを順に使っても、結果が変わらない", () => {
  const schemas = Array.from({ length: 120 }, (_, value) => only({ const: value }))
  for (const [value, schema] of schemas.entries()) {
    assert.deepEqual([accepts(schema, value), accepts(schema, value + 1)], [true, false])
  }
  assert.equal(accepts(schemas[0] ?? {}, 0), true)
})

test("オブジェクトが継承する名前の項目も、値がなければ「ない」とみなす", () => {
  const schema = only(true, {
    required: ["constructor", "toString"],
    additionalProperties: { type: "string" },
  })
  refuses(() => validate({ a: 1 }, schema), "請求書 が指定スキーマに合いません（required）。")
  validate({ constructor: "a", toString: "b" }, schema)
  refuses(() => validate({ constructor: 1, toString: "b" }, schema), /^constructor が.*（type）/)
})

test("不備のある場所を、項目名をつないで示す", () => {
  const schema = parseSchema(
    JSON.stringify({
      type: "object",
      properties: {
        "a/b": { properties: { "c~d": { items: { type: "string" } } } },
        件数: { type: "integer", minimum: 1 },
        種別: { oneOf: [{ const: "x" }, { type: "integer" }] },
        条件: { if: { type: "string" }, then: { minLength: 3 }, else: { type: "null" } },
      },
      propertyNames: { maxLength: 4 },
      unevaluatedProperties: false,
    })
  )
  for (const [data, message] of [
    [{ "a/b": { "c~d": ["x", 1] } }, "a/b.c~d.1 が指定スキーマに合いません（type）。"],
    [{ 件数: 0 }, "件数 が指定スキーマに合いません（minimum）。"],
    [{ 種別: null }, "種別 が指定スキーマに合いません（oneOf）。"],
    [{ 条件: "ab" }, "条件 が指定スキーマに合いません（minLength）。"],
    [{ 条件: 1 }, "条件 が指定スキーマに合いません（type）。"],
    [{ 長い名前の項目: 1 }, "請求書 が指定スキーマに合いません（maxLength）。"],
    [{ 他: 1 }, "請求書 が指定スキーマに合いません（unevaluatedProperties）。"],
  ] as const) {
    refuses(() => validate(data, schema), message)
  }
  refuses(
    () => validate({ a: { b: 1 } }, only({ properties: { b: false } })),
    "a.b は指定スキーマで使用できない項目です。"
  )
})

test("formatは、以前と同じ種類だけを検査する", () => {
  for (const [format, valid, invalid] of [
    ["date", ["2028-02-29"], ["2026-02-29", "2026-1-1", "20261231", ""]],
    ["time", ["12:34:56", "1:2:3"], ["24:00:00", "12:60:00", "12:34", "12:34:56Z"]],
    ["email", ["a@b", "@"], ["ab", ""]],
    ["idn-email", ["見本@例え.jp"], ["見本"]],
    ["idn-hostname", ["例え.jp", "example.com"], ["a b"]],
    ["ipv4", ["127.0.0.1"], ["01.2.3.4", "256.0.0.1", "1.2.3"]],
    ["ipv6", ["::1", "2001:db8::1"], ["fe80::1%eth0", ":::", "1.2.3.4"]],
    ["regex", ["^a$", "(?P<x>a)", "[\\w\\-]"], ["(", "["]],
    [
      "uuid",
      ["550e8400-e29b-41d4-a716-446655440000", "550E8400-E29B-41D4-A716-446655440000"],
      ["550e8400e29b41d4a716446655440000", "x"],
    ],
    // 以前の環境で検査していなかった種類は、検査しないままにする。
    ["date-time", ["x"], []],
    ["uri", ["x"], []],
    ["hostname", ["!"], []],
    ["独自", ["x"], []],
  ] as const) {
    const schema = only({ format })
    for (const value of [...valid, 1, null]) assert(accepts(schema, value), `${format} ${value}`)
    for (const value of invalid) assert(!accepts(schema, value), `${format} ${value}`)
  }
})

test("patternは、以前と同じ書き方と文字の範囲で検査する", () => {
  for (const [pattern, valid, invalid] of [
    ["^T\\d{13}$", ["T1234567890123", "T１２３４５６７８９０１２３"], ["T123", "t1234567890123"]],
    // 部分一致。前後を固定しない限り、どこにあってもよい。
    ["\\d", ["第1号", "１"], ["第一号", "²", ""]],
    ["^\\w+$", ["請求書_1", "カタカナ", "é"], ["a b", "ｶ)", "e\u0301", ""]],
    ["^[\\w\\-/]+$", ["請求-1/2"], ["請求 1"]],
    ["^\\W+$", [" -！", "\u0301"], ["_", "あ"]],
    ["^[\\W\\d]+$", ["1-2 ＿", "1\u0301"], ["_", "あ"]],
    ["^[^\\W\\d_]+$", ["請求書Ａé"], ["請求1", "a_b", "-"]],
    ["^[^\\d]+$", ["請求"], ["請求１"]],
    ["\\AINV\\-\\d+\\Z", ["INV-1"], ["AINV-1", "INV-1a"]],
    ["(?P<年>\\d{4})年", ["2026年"], ["26年"]],
    ["(?i)^inv", ["INV-1", "inv-1"], ["請求"]],
    ["^[\\#\\%\\@\\ \\'\\\"]+$", ["#%@ '\""], ["\\"]],
    ["^.{1,2}$", ["😀😀"], ["😀😀😀", ""]],
    ["^[ァ-ヶー]+$", ["カタカナ"], ["ｶﾀｶﾅ"]],
    ["^\\\\u8acb$", ["\\u8acb"], ["請"]],
  ] as const) {
    const schema = only({ pattern })
    for (const value of [...valid, 1, null]) assert(accepts(schema, value), `${pattern} ${value}`)
    for (const value of invalid) assert(!accepts(schema, value), `${pattern} ${value}`)
  }
  // 範囲の片側が文字の種類になる誤りを、別の範囲と読まない。
  for (const pattern of ["[\\w-x]", "[!-\\w]", "[a-\\d]", "[", "*", "(?P=x)"]) {
    refuses(() => only({ pattern }), UNREADABLE)
  }
  refuses(
    () => validate({ a: "x" }, only({ pattern: "^\\d+$" })),
    "a が指定スキーマに合いません（pattern）。"
  )
})

test("数値・文字数・配列の条件を確かめる", () => {
  for (const [spec, valid, invalid] of [
    [{ multipleOf: 0.5 }, [1.5, 2, 0], [0.3]],
    [{ multipleOf: 5 }, [10, -5], [12, 0.5]],
    [{ type: "integer" }, [1, -1, 0], [1.5, "1", true]],
    [{ type: "number" }, [1, 0.5], ["1", null, NaN]],
    [{ exclusiveMinimum: 0, maximum: 10 }, [0.1, 10], [0, 10.1]],
    [{ minimum: 0, exclusiveMaximum: 10 }, [0, 9.9], [-0.1, 10]],
    [{ minItems: 1, maxItems: 2 }, [[1], [1, 2]], [[], [1, 2, 3]]],
    [{ minProperties: 1, maxProperties: 1 }, [{ b: 1 }], [{}, { b: 1, c: 2 }]],
    [{ maxLength: 1 }, ["😀", "あ"], ["😀😀", "e\u0301"]],
    [
      { uniqueItems: true },
      [
        [1, "1"],
        [{ a: 1 }, { a: 2 }],
      ],
      [
        [1, 1],
        [
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ],
      ],
    ],
    [{ enum: [1, null, { a: [1] }] }, [1, null, { a: [1] }], ["1", { a: [2] }]],
    [{ prefixItems: [{ type: "integer" }], items: false }, [[1], []], [[1, 2], ["1"]]],
    [{ contains: { const: 1 }, minContains: 2 }, [[1, 1]], [[1]]],
  ] as const) {
    const schema = only(spec)
    for (const value of valid) assert(accepts(schema, value), JSON.stringify([spec, value]))
    for (const value of invalid) assert(!accepts(schema, value), JSON.stringify([spec, value]))
  }
})

test("配列に必要な値の数を、入れ子の行ごとに数える", () => {
  const integer = { type: "integer" }
  const contains = { const: 1 }
  for (const [spec, valid, invalid] of [
    [
      { items: { contains } },
      [[], [[1], [2, 1]]],
      [
        [[1], []],
        [[], [1]],
        [[1], [2]],
      ],
    ],
    [
      { items: { contains, maxContains: 1 } },
      [[[1], [1, 2]]],
      [
        [[1], [1, 1]],
        [[1], []],
      ],
    ],
    [{ prefixItems: [integer, integer], contains }, [[1], [2, 1], [2, 2, 1]], [[], [2], [2, 2]]],
    [{ contains, minContains: 0 }, [[], [2], [1, 1]], []],
    [{ contains, minContains: 0, maxContains: 1 }, [[], [1, 2]], [[1, 1]]],
    [{ contains: false }, ["配列以外"], [[], [1]]],
  ] as const) {
    judges(only(spec), valid, invalid)
  }
})

test("ほかの宣言で検査していない項目だけに、unevaluatedの条件を使う", () => {
  const type = { properties: { 種別: { const: "追加" } }, required: ["種別"] }
  const fee = { properties: { 手数料: { type: "integer" } } }
  const memo = { properties: { 備考: { type: "string" } }, required: ["備考"] }
  const unevaluatedProperties = false
  const unevaluatedItems = false
  for (const [spec, valid, invalid] of [
    [
      { if: type, then: fee, else: memo, unevaluatedProperties },
      [{ 種別: "追加" }, { 種別: "追加", 手数料: 1 }, { 備考: "a" }],
      [{ 種別: "追加", 備考: "a" }, { 種別: "追加", constructor: 1 }, { 備考: "a", 手数料: 1 }, {}],
    ],
    [
      { anyOf: [type, memo], unevaluatedProperties },
      [{ 種別: "追加" }, { 備考: "a" }, { 種別: "追加", 備考: "a" }],
      [
        { 種別: "取消", 備考: "a" },
        { 種別: "追加", 備考: 1 },
        { 種別: "追加", 手数料: 1 },
      ],
    ],
    [
      { oneOf: [type, memo], unevaluatedProperties },
      [{ 種別: "追加" }, { 備考: "a" }],
      [
        { 種別: "追加", 備考: "a" },
        { 備考: "a", 手数料: 1 },
      ],
    ],
    [
      {
        dependentSchemas: { 種別: fee },
        patternProperties: { "^種": true },
        unevaluatedProperties,
      },
      [{}, { 種別: 1 }, { 種別: 1, 手数料: 1 }],
      [{ 手数料: 1 }, { 種別: 1, 手数料: "1" }],
    ],
    [
      { allOf: [memo], unevaluatedProperties: { type: "integer" } },
      [{ 備考: "a" }, { 備考: "a", 他: 1 }],
      [{ 備考: "a", 他: "b" }],
    ],
    [
      { allOf: [{ additionalProperties: { type: "integer" } }], unevaluatedProperties },
      [{}, { 手数料: 1 }],
      [{ 手数料: "a" }],
    ],
    [{ allOf: [{ items: { type: "integer" } }], unevaluatedItems }, [[], [1, 2]], [["a"]]],
    [
      { prefixItems: [true], contains: { type: "string" }, unevaluatedItems },
      [["a"], [1, "a"], [1, "a", "b"]],
      [[1], [1, "a", 2], []],
    ],
    [
      {
        if: { prefixItems: [{ const: 1 }] },
        then: { prefixItems: [true, true] },
        unevaluatedItems,
      },
      [[], [1], [1, 2]],
      [[2], [1, 2, 3]],
    ],
    // Ajvのままでは、条件に当てはまらない値で例外になる組み合わせ。
    [
      { if: type, then: fee, patternProperties: { "^x-": { type: "integer" } } },
      [
        { 種別: "追加", 手数料: 1, "x-a": 1 },
        { 手数料: "a", "x-a": 1 },
      ],
      [
        { 種別: "追加", 手数料: "a", "x-a": 1 },
        { 種別: "追加", "x-a": "a" },
      ],
    ],
  ] as const) {
    judges(only(spec), valid, invalid)
  }
})

test("空の選択肢と、空の名前の必須項目も検査する", () => {
  judges(only({ enum: [] }), [], [null, 0, "", []])
  judges(only({ required: [""] }), [{ "": 1 }, "オブジェクト以外"], [{}, { a: 1 }])
})

test("保存できない数値と文字を、別の値に変わる前に断る", () => {
  const schema = only(true)
  for (const a of [
    0,
    -0,
    0.1,
    1e-7,
    1e21 / 3e21,
    Number.MAX_SAFE_INTEGER,
    "髙😀",
    [],
    {},
    [null],
  ]) {
    validate({ a }, schema)
  }
  for (const a of [
    Number.MAX_SAFE_INTEGER + 1,
    -(2 ** 53),
    1e300,
    Infinity,
    NaN,
    "\ud800",
    [{ b: "\udc00" }],
    { "\ud800": 1 },
    undefined,
    1n,
    () => 1,
  ]) {
    refuses(() => validate({ a }, schema), SIZE)
  }
  const deep = parseData(`{"a": ${"[".repeat(100_000)}${"]".repeat(100_000)}}`)
  refuses(() => validate(deep, schema), SIZE)
})

test("保存する内容の上限は、以前と同じ128KBで数える", () => {
  const schema = only(true)
  const limit = 128 * 1024
  const empty = '{"a": ""}'.length
  for (const [size, value] of [
    [limit - empty, (count: number) => "x".repeat(count)],
    [Math.floor((limit - empty) / 3), (count: number) => "あ".repeat(count)],
    [Math.floor((limit - empty) / 2), (count: number) => "\n".repeat(count)],
    [43_688, (count: number) => new Array<number>(count).fill(1)],
    [13_106, (count: number) => Array.from({ length: count }, () => ({ b: 1 }))],
  ] as const) {
    validate({ a: value(size) }, schema)
    refuses(() => validate({ a: value(size + 1) }, schema), SIZE)
  }
})

test("抽出結果はJSONオブジェクトだけを受け取る", () => {
  assert.deepEqual(parseData('{"issuer": "見本", "total": 1100}'), { issuer: "見本", total: 1100 })
  for (const text of ["{", "", "NaN", '{"a": 1,}', '\ufeff{"a": 1}']) {
    refuses(() => parseData(text), "抽出結果のJSONを読み込めません。記述を確認してください。")
  }
  const wrong = "抽出結果にはJSONオブジェクトが必要です。"
  for (const text of ["[1]", "null", '"a"', "1"]) refuses(() => parseData(text), wrong)
  for (const value of [null, undefined, [], "a", 1]) {
    refuses(() => validate(value, only(true)), wrong)
  }
})

test("スキーマのファイルを読めない理由を示す", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "invoice-schema-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const save = (name: string, content: string | Uint8Array) => {
    const path = join(folder, name)
    writeFileSync(path, content)
    return path
  }
  const text = '{"type": "object", "properties": {"備考": {"type": "string"}}}'
  assert.deepEqual(loadSchema(save("正しい.json", text)), JSON.parse(text))

  const unopened = "指定したJSON Schemaを開けません。パスと文字コードを確認してください。"
  refuses(() => loadSchema(join(folder, "なし.json")), unopened)
  refuses(() => loadSchema(folder), unopened)
  refuses(() => loadSchema(save("cp932.json", Uint8Array.of(0x94, 0xf5, 0x8d, 0x6c))), unopened)
  refuses(() => loadSchema(save("bom.json", `\ufeff${text}`)), UNREADABLE)
  refuses(() => loadSchema(save("途中.json", text.slice(0, 30))), UNREADABLE)
  refuses(
    () => loadSchema(save("外部.json", text.replace('"type": "string"', '"$ref": "a.json"'))),
    LOCAL_ONLY
  )
})
