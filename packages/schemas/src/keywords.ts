/**
 * Ajvの判定が以前の検査と異なる宣言を、以前と同じ手順の検査に置き換える。
 *
 * Ajv 8.21は、繰り返しの中に空の配列があると contains の不足を見落とす。unevaluatedItems と
 * unevaluatedProperties では、if や contains などと組み合わせたときに、検査済みの範囲を取り違える。
 */

import type { Ajv2020, ValidateFunction } from "ajv/dist/2020.js"
import { compilePattern } from "./pattern"
import { DEFS, isObject, type Schema } from "./resolve-schema"

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** $defs は、このAjvで組み立てるスキーマの参照先。 */
export function replaceKeywords(ajv: Ajv2020, $defs: Schema): void {
  const checks = new Map<Schema, ValidateFunction>()
  const matches = (schema: unknown, value: unknown): boolean => {
    if (!isObject(schema)) return schema !== false
    const check = checks.get(schema) ?? ajv.compile({ ...schema, $defs })
    checks.set(schema, check)
    return Boolean(check(value))
  }

  /** スキーマのいずれかの宣言が検査する、配列の番号または項目名。 */
  const covered = (schema: unknown, data: object): string[] => {
    if (!isObject(schema)) return []
    const allows = (keyword: string, value: unknown) =>
      keyword in schema && matches(schema[keyword], value)
    const isList = Array.isArray(data)
    const keys = Object.entries(data)
      .filter(([key, value]) =>
        isList
          ? "items" in schema ||
            Number(key) < listOf(schema.prefixItems).length ||
            allows("contains", value) ||
            allows("unevaluatedItems", value)
          : Object.hasOwn(Object(schema.properties), key) ||
            Object.keys(Object(schema.patternProperties)).some((pattern) =>
              compilePattern(pattern).test(key)
            ) ||
            allows("additionalProperties", value) ||
            allows("unevaluatedProperties", value)
      )
      .map(([key]) => key)

    // 同じ値に当てはまる、ほかの定義。
    const { $ref, allOf, anyOf, oneOf, if: condition } = schema
    const others = [allOf, anyOf, oneOf].flatMap(listOf).filter((item) => matches(item, data))
    if (typeof $ref === "string") others.push($defs[$ref.slice(DEFS.length)])
    if (condition !== undefined) {
      others.push(...(matches(condition, data) ? [condition, schema.then] : [schema.else]))
    }
    for (const [key, item] of Object.entries(Object(schema.dependentSchemas))) {
      if (!isList && Object.hasOwn(data, key)) others.push(item)
    }
    return [...keys, ...others.flatMap((item) => covered(item, data))]
  }
  const isCovered = (_: unknown, data: object, schema?: Schema): boolean => {
    const keys = new Set(covered(schema, data))
    return Object.keys(data).every((key) => keys.has(key))
  }

  for (const keyword of ["contains", "unevaluatedItems", "unevaluatedProperties"]) {
    ajv.removeKeyword(keyword)
  }
  ajv.addKeyword({
    keyword: "contains",
    type: "array",
    // Ajvは、配列が prefixItems より短いと、その後の検査を飛ばす。
    before: "prefixItems",
    validate: (rule: unknown, data: unknown[], schema: Schema = {}) => {
      const { minContains = 1, maxContains = Infinity } = schema
      const count = data.filter((item) => matches(rule, item)).length
      return count >= Number(minContains) && count <= Number(maxContains)
    },
  })
  ajv.addKeyword({ keyword: "unevaluatedItems", type: "array", validate: isCovered })
  ajv.addKeyword({ keyword: "unevaluatedProperties", type: "object", validate: isCovered })
  // Ajv自身の記録は使わない。patternProperties と if などを組み合わせると例外になる。
  ajv.opts.unevaluated = false
}
