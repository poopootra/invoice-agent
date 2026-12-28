/**
 * 保存したJSON Schemaを、Ajvに渡す形に直す。
 *
 * 定義として使う位置だけをたどり、以前の検査が使っていた宣言だけを写す。項目名や、const・enum に
 * 書いた値は、宣言と同じ名前でもそのまま残る。参照先もここで決め、番号を付けて $defs にまとめる。
 */

import { ValidationError } from "./errors"

export type Schema = Record<string, unknown>

/** 組み立てたスキーマの中で、参照先の番号の前に付ける位置。 */
export const DEFS = "#/$defs/"
export const BROKEN_REFERENCE = "スキーマ内の参照先や循環する定義を確認してください。"

// 1つの定義を書く宣言。
const SINGLE = new Set([
  "additionalProperties",
  "contains",
  "contentSchema",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties",
])
// 定義を並べる宣言と、定義に名前を付けて書く宣言。
const GROUP = new Set([
  "$defs",
  "allOf",
  "anyOf",
  "definitions",
  "dependentSchemas",
  "oneOf",
  "patternProperties",
  "prefixItems",
  "properties",
])
// 定義を含まない宣言。
const PLAIN = new Set([
  "const",
  "dependentRequired",
  "enum",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "format",
  "maxContains",
  "maxItems",
  "maxLength",
  "maxProperties",
  "maximum",
  "minContains",
  "minItems",
  "minLength",
  "minProperties",
  "minimum",
  "multipleOf",
  "pattern",
  "required",
  "type",
  "uniqueItems",
])
// 値の検査に使う宣言。除いた3つは、参照先になるだけで検査はしない。
const CHECKS = SINGLE.union(GROUP)
  .union(PLAIN)
  .difference(new Set(["$defs", "contentSchema", "definitions"]))

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 宣言の値のうち、定義として使う部分を change の結果に置き換える。 */
function mapSchemas(
  keyword: string,
  value: unknown,
  change: (schema: unknown) => unknown
): unknown {
  if (SINGLE.has(keyword)) return change(value)
  if (!GROUP.has(keyword)) return value
  if (Array.isArray(value)) return value.map((item) => change(item))
  if (!isObject(value)) return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, change(item)]))
}

/** %で符号化した文字を戻す。符号化ではない %（「税率10%」など）は、そのまま残す。 */
function decode(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (codes) =>
    Buffer.from(codes.replaceAll("%", ""), "hex").toString()
  )
}

/** 参照の「#」が指す起点。$id のある定義の中では、その定義になる。 */
function baseOf(schema: Schema, parent: Schema): Schema {
  return typeof schema.$id === "string" ? schema : parent
}

export function resolveSchema(root: Schema): Schema & { $defs: Schema } {
  const bases = new Map<unknown, Schema>()
  const anchors: { keyword: string; name: unknown; base: Schema; schema: Schema }[] = []
  const register = (schema: unknown, parent: Schema): void => {
    if (!isObject(schema)) return
    const base = baseOf(schema, parent)
    bases.set(schema, base)
    for (const [keyword, value] of Object.entries(schema)) {
      if (keyword === "$anchor" || keyword === "$dynamicAnchor") {
        anchors.push({ keyword, name: value, base, schema })
      }
      mapSchemas(keyword, value, (child) => register(child, base))
    }
  }
  register(root, root)

  const findAnchor = (keyword: string, name: string, base?: Schema): Schema | undefined =>
    anchors.find((it) => it.keyword === keyword && it.name === name && it.base === base)?.schema

  /**
   * 参照先と、その中の参照の起点を返す。first は、参照を最初にたどった $id のある定義。
   * 同じ名前の $dynamicAnchor がそこにもあれば、近くのものより優先する。
   */
  const find = (reference: string, base: Schema, first?: Schema): [unknown, Schema] => {
    const fragment = reference.slice(1)
    if (fragment && !fragment.startsWith("/")) {
      const dynamic = findAnchor("$dynamicAnchor", fragment, base)
      const target = dynamic
        ? (findAnchor("$dynamicAnchor", fragment, first) ?? dynamic)
        : findAnchor("$anchor", fragment, base)
      if (!target) throw new ValidationError(BROKEN_REFERENCE)
      return [target, bases.get(target) ?? base]
    }
    let [target, home]: [unknown, Schema] = [base, base]
    for (const part of decode(fragment).split("/").slice(1)) {
      const name = part.replaceAll("~1", "/").replaceAll("~0", "~")
      target = Object.getOwnPropertyDescriptor(Object(target), name)?.value
      if (target === undefined) throw new ValidationError(BROKEN_REFERENCE)
      home = bases.get(target) ?? home
    }
    return [target, home]
  }

  const $defs: Schema = {}
  const names = new Map<Schema | undefined, Map<unknown, string>>()
  /** 参照先を $defs に写し、その位置を返す。 */
  const refer = (reference: string, base: Schema, outer?: Schema): string => {
    const first = outer ?? (base.$id === undefined ? undefined : base)
    const [target, home] = find(reference, base, first)
    const known = names.get(first) ?? new Map<unknown, string>()
    names.set(first, known)
    let name = known.get(target)
    if (name === undefined) {
      name = String(Object.keys($defs).length)
      known.set(target, name)
      // 循環する定義から戻ってきても番号が重ならないよう、先に場所を取る。
      $defs[name] = true
      $defs[name] = isObject(target) ? copy(target, home, first) : target
    }
    return DEFS + name
  }

  const copy = (schema: Schema, base: Schema, first?: Schema): Schema => {
    const result: Schema = {}
    for (const [keyword, value] of Object.entries(schema)) {
      if (!CHECKS.has(keyword)) continue
      result[keyword] = mapSchemas(keyword, value, (child) =>
        isObject(child) ? copy(child, baseOf(child, base), first) : child
      )
    }
    // Ajvは空の enum を受け付けない。どの値とも等しくない NaN を入れ、必ず誤りになるようにする。
    if (Array.isArray(result.enum) && !result.enum.length) result.enum = [NaN]
    const { $ref, $dynamicRef } = schema
    if (typeof $ref === "string") result.$ref = refer($ref, base, first)
    if (typeof $dynamicRef === "string") {
      result.allOf = [{ $ref: refer($dynamicRef, base, first) }, result.allOf ?? []].flat()
    }
    return result
  }

  return { ...copy(root, root), $defs }
}
