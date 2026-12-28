/** 請求書ごとに保存したJSON Schema（Draft 2020-12）でデータを検査する。 */

import { isIPv4, isIPv6 } from "node:net"
import { domainToASCII } from "node:url"
import { isCalendarDate } from "@invoice/zengin"
import { Ajv2020, type Options, type ValidateFunction } from "ajv/dist/2020.js"
import { ValidationError } from "./errors"
import { replaceKeywords } from "./keywords"
import { compilePattern } from "./pattern"
import { BROKEN_REFERENCE, isObject, resolveSchema } from "./resolve-schema"

const DRAFT = "https://json-schema.org/draft/2020-12/schema"
const BROKEN_SCHEMA = "JSON Schemaを読み込めません。内容を確認してください。"

function isPattern(text: string): boolean {
  try {
    return Boolean(compilePattern(text))
  } catch {
    return false
  }
}

const OPTIONS: Options = {
  // ここにない format は検査に使わない。
  strict: false,
  logger: false,
  // constructor などの項目名を、オブジェクトが継承する値と取り違えない。
  ownProperties: true,
  // 不足する項目を1つずつ調べる。まとめて調べると、空の項目名の不足を見落とす。
  loopRequired: 0,
  code: { regExp: Object.assign(compilePattern, { code: "new RegExp" }) },
  formats: {
    date: isCalendarDate,
    time: /^(?:2[0-3]|[01]?[0-9]):[0-5]?[0-9]:[0-5]?[0-9]$/,
    email: /@/,
    "idn-email": /@/,
    "idn-hostname": (value: string) => domainToASCII(value) !== "",
    ipv4: isIPv4,
    ipv6: (value: string) => isIPv6(value) && !value.includes("%"),
    regex: isPattern,
    uuid: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  },
}

const compiled = new Map<string, ValidateFunction>()

/** スキーマの不備を ValidationError にする。同じ内容のスキーマは1度だけ組み立てる。 */
export function compileSchema(schema: object): ValidateFunction {
  try {
    const text = JSON.stringify(schema)
    const known = compiled.get(text)
    if (known) return known
    const source: unknown = JSON.parse(text)
    const ajv = new Ajv2020(OPTIONS)
    if (!isObject(source) || !ajv.validate(DRAFT, source)) throw new ValidationError(BROKEN_SCHEMA)
    const resolved = resolveSchema(source)
    replaceKeywords(ajv, resolved.$defs)
    const check = ajv.compile(resolved)
    if (compiled.size >= 100) compiled.clear()
    compiled.set(text, check)
    return check
  } catch (error) {
    if (error instanceof ValidationError) throw error
    throw new ValidationError(error instanceof RangeError ? BROKEN_REFERENCE : BROKEN_SCHEMA)
  }
}

export function checkData(data: unknown, schema: object): void {
  const check = compileSchema(schema)
  try {
    if (check(data)) return
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    throw new ValidationError(BROKEN_REFERENCE)
  }
  // 最後の誤りが全体の結果を表す。propertyNames だけは、その前にある条件を示す。
  const problem = check.errors?.findLast(({ keyword }) => keyword !== "propertyNames")
  const place = problem?.instancePath
    .split("/")
    .slice(1)
    .map((name) => name.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join(".")
  if (problem?.keyword === "false schema") {
    throw new ValidationError(`${place || "請求書"} は指定スキーマで使用できない項目です。`)
  }
  throw new ValidationError(
    `${place || "請求書"} が指定スキーマに合いません（${problem?.keyword}）。`
  )
}
