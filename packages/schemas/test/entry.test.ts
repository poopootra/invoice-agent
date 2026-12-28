/** 他のパッケージと画面から使う入口。 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { ValidationError as ZenginError } from "@invoice/zengin/errors"
import { Conflict, LookupError, ValidationError, type Sender, type Status } from "../src/index"
import { senderSchema, statusSchema } from "../src/server"

test("エラーの種類を、HTTPステータスとクラスで見分けられる", () => {
  const conflict = new Conflict("別の画面で変更されています。")
  const missing = new LookupError("請求書がありません。")
  assert.deepEqual(
    [new ValidationError("a"), conflict, missing].map(({ name, status }) => [name, status]),
    [
      ["ValidationError", 400],
      ["Conflict", 409],
      ["LookupError", 404],
    ]
  )
  assert.equal(conflict.message, "別の画面で変更されています。")
  assert(conflict instanceof ValidationError && conflict instanceof Error)
  assert(!(missing instanceof ValidationError) && missing instanceof Error)
  // 全銀の検査で起きたエラーも、同じクラスとして扱える。
  assert.equal(ValidationError, ZenginError)
})

test("振込依頼人は、6項目の文字列だけを受け取る", () => {
  const sender: Sender = {
    client_code: "0123456789",
    name_kana: "ｶ)ｼｹﾝ",
    bank_code: "0001",
    branch_code: "007",
    account_type: "2",
    account_number: "00123",
  }
  assert.deepEqual(senderSchema.parse(sender), sender)
  assert.deepEqual(Object.keys(senderSchema.shape), Object.keys(sender))
  const { client_code, ...rest } = sender
  for (const value of [
    rest,
    { ...sender, memo: "" },
    { ...sender, client_code: Number(client_code) },
    { ...sender, account_number: null },
    {},
    [],
    null,
    undefined,
    "",
  ]) {
    assert.equal(senderSchema.safeParse(value).success, false, JSON.stringify(value))
  }
})

test("請求書の状態は、決めた4種類だけを受け取る", () => {
  const statuses: Status[] = ["draft", "approved", "exported", "paid"]
  assert.deepEqual(statusSchema.options, statuses)
  for (const value of ["", "Draft", "deleted", null, undefined, 1, ["draft"]]) {
    assert.equal(statusSchema.safeParse(value).success, false, JSON.stringify(value))
  }
})

/** 値として読み込むモジュールを、同じリポジトリの中はたどって集める。 */
function modules(file: URL, found = new Set<string>()): Set<string> {
  if (found.has(file.href)) return found
  found.add(file.href)
  const source = readFileSync(file, "utf8")
  for (const [, name = ""] of source.matchAll(
    /^(?:import|export)\s(?!type\b)(?:[^"]*?\sfrom\s)?"([^"]+)"/gm
  )) {
    if (name === "@invoice/zengin/errors") {
      modules(new URL("../../zengin/src/errors.ts", import.meta.url), found)
    } else if (name.startsWith(".")) modules(new URL(`${name}.ts`, file), found)
    else found.add(name)
  }
  return found
}

test("画面用の入口から、Zod・Ajv・Node.jsの機能を読み込まない", () => {
  const src = new URL("../src/", import.meta.url)
  const browser = [...modules(new URL("index.ts", src))]
  assert.deepEqual(
    browser.filter((name) => !name.startsWith("file:")),
    []
  )
  for (const file of browser) {
    assert.doesNotMatch(readFileSync(new URL(file), "utf8"), /\b(?:Buffer|process|require)\b/, file)
  }
  // 調べ方が正しければ、サーバー用の入口からは見つかる。
  const server = modules(new URL("server.ts", src))
  for (const name of ["node:fs", "zod", "ajv/dist/2020.js"]) assert(server.has(name), name)
})
