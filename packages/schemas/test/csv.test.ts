import assert from "node:assert/strict"
import { test } from "node:test"
import { CsvError, readCsv } from "../src/csv"

function read(text: string): [number, string[]][] {
  return Array.from(readCsv(text), ({ line, cells }) => [line, cells])
}

test("引用符の中のカンマ・改行・引用符を、値として読む", () => {
  assert.deepEqual(read('a,"b,c","d""e"\r\n"f\r\ng",,""\n'), [
    [1, ["a", "b,c", 'd"e']],
    [3, ["f\r\ng", "", ""]],
  ])
  // 引用符で始まらない欄の引用符は、ただの文字として扱う。
  assert.deepEqual(read('5"型,a""b'), [[1, ['5"型', 'a""b']]])
})

test("改行の種類が混ざっても、行番号がずれない", () => {
  assert.deepEqual(read("a\rb\nc\r\n\r\nd"), [
    [1, ["a"]],
    [2, ["b"]],
    [3, ["c"]],
    [4, [""]],
    [5, ["d"]],
  ])
  assert.deepEqual(read(""), [])
  assert.deepEqual(read("\n"), [[1, [""]]])
  assert.deepEqual(read(","), [[1, ["", ""]]])
})

test("閉じない引用符や、閉じた後の文字がある行を示す", () => {
  for (const [text, line] of [
    ['"a', 1],
    ['a\n"b\nc\nd', 4],
    ['a\n"b\n', 2],
    ['a\n"b"c\n', 2],
    ['a\n"b\nc" ,d\n', 3],
    ['"a"""b"', 1],
  ] as const) {
    assert.throws(
      () => read(text),
      (error) => error instanceof CsvError && error.line === line,
      JSON.stringify(text)
    )
  }
})

test("引用符を閉じ忘れた大きなファイルを、最後まで読み進めない", () => {
  const limit = 131_072
  assert.equal(read("x".repeat(limit))[0]?.[1][0]?.length, limit)
  assert.equal(read(`"${"x".repeat(limit)}"`)[0]?.[1][0]?.length, limit)
  for (const [text, line] of [
    ["x".repeat(limit + 1), 1],
    [`"${"x".repeat(limit + 1)}"`, 1],
    [`"${"x\n".repeat(limit)}"`, 65_537],
    [`"${'""'.repeat(limit + 1)}"`, 1],
  ] as const) {
    assert.throws(
      () => read(text),
      (error) => error instanceof CsvError && error.line === line
    )
  }
})
