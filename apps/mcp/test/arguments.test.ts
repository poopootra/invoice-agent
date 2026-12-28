/** 指定の読み取り方と誤りの文が、以前のコマンド（Python の argparse）と同じであることを確かめる。 */
import assert from "node:assert/strict"
import { test } from "node:test"

import {
  HelpRequest,
  UsageError,
  choice,
  flag,
  identifier,
  integer,
  location,
  many,
  one,
  parse,
  text,
} from "../src/arguments.ts"

const SYNTAX = {
  prog: "app check",
  arguments: {
    source: one("source", text, { required: true }),
    date: one("--date", text, { required: true, metavar: "YYYY-MM-DD", help: "振込指定日" }),
    ids: many("--ids", identifier, { extend: true, metavar: "N" }),
    pages: many("--pages", integer),
    client: one("--client", text),
    client_id: one("--client-id", identifier),
    state: one("--state", choice(["draft", "paid"])),
    confirm: flag("--confirm"),
  },
  exclusive: { names: ["client", "client_id"] },
}
const STRICT = { ...SYNTAX, strict: true }
const NEEDED = ["a.pdf", "--date", "d"]

function read(argv: string[], syntax: typeof SYNTAX & { strict?: boolean } = SYNTAX) {
  const { values, unknown } = parse(syntax, argv)
  return { ...Object.fromEntries(Object.entries(values).filter(([, value]) => value)), unknown }
}

function message(argv: string[], syntax?: Parameters<typeof read>[1]): string {
  try {
    read(argv, syntax)
  } catch (error) {
    assert.ok(error instanceof UsageError, String(error))
    return error.message
  }
  assert.fail(`受け付けられました。${argv.join(" ")}`)
}

test("順番とオプションの書き方を問わず、値を変えずに読み取る", () => {
  const needed = { source: "a.pdf", date: "d", unknown: [] }
  const cases: [string[], object][] = [
    [NEEDED, needed],
    [["--date=d", "a.pdf"], needed],
    [["--date", "d", "--", "a.pdf"], needed],
    [[...NEEDED, "--ids", "1", "2", "--confirm"], { ...needed, ids: [1, 2], confirm: true }],
    [[...NEEDED, "--ids=3", "--ids", "1"], { ...needed, ids: [3, 1] }],
    // 後の指定で置き換える一覧と、後の指定を加える一覧がある。
    [[...NEEDED, "--pages", "1", "--pages", "2", "-3"], { ...needed, pages: [2, -3] }],
    // = の後、空の文字列、- だけ、負の数、空白を含む文は、そのまま値になる。
    [[...NEEDED, "--client", ""], { ...needed }],
    [[...NEEDED, "--client=--x=y"], { ...needed, client: "--x=y" }],
    [[...NEEDED, "--client", "-"], { ...needed, client: "-" }],
    [[...NEEDED, "--client", "-1.5"], { ...needed, client: "-1.5" }],
    [[...NEEDED, "--client", "-見本 商事"], { ...needed, client: "-見本 商事" }],
    [["--date", "d", "--", "-a.pdf"], { ...needed, source: "-a.pdf" }],
    // 当てはまらない語は、呼び出し側でまとめて知らせる。
    [
      [...NEEDED, "b.pdf", "--bogus", "--x=1"],
      { ...needed, unknown: ["b.pdf", "--bogus", "--x=1"] },
    ],
  ]
  for (const [argv, expected] of cases) {
    assert.deepEqual(read(argv), expected, argv.join(" "))
    assert.deepEqual(read(argv, STRICT), expected, argv.join(" "))
  }
})

test("誤りの文で、直す引数と理由が分かる", () => {
  const cases: [string[], string][] = [
    [[], "the following arguments are required: source, --date"],
    [["a.pdf"], "the following arguments are required: --date"],
    [["a.pdf", "--date"], "argument --date: expected one argument"],
    [["a.pdf", "--date", "--confirm"], "argument --date: expected one argument"],
    [["a.pdf", "--date", "--", "d"], "argument --date: expected one argument"],
    [[...NEEDED, "--ids"], "argument --ids: expected at least one argument"],
    [[...NEEDED, "--confirm=1"], "argument --confirm: ignored explicit argument '1'"],
    [[...NEEDED, "--pages", "1.0"], "argument --pages: invalid int value: '1.0'"],
    [
      [...NEEDED, "--state", "x"],
      "argument --state: invalid choice: 'x' (choose from draft, paid)",
    ],
    [
      [...NEEDED, "--client", "x", "--client-id", "1"],
      "argument --client-id: not allowed with argument --client",
    ],
    ...["0", "-1", "", "1,2", "1_0", "１", "+1"].map((id): [string[], string] => [
      [...NEEDED, "--ids", "1", id],
      "argument --ids: 1以上の整数を指定してください。",
    ]),
  ]
  for (const [argv, expected] of cases) {
    assert.equal(message(argv), expected)
    assert.equal(message(argv, STRICT), expected)
  }

  const exclusive = { ...SYNTAX.exclusive, required: true }
  assert.equal(
    message(NEEDED, { ...SYNTAX, exclusive }),
    "one of the arguments --client --client-id is required"
  )
})

test("省いた名前と2回目の値は、JSONを返すコマンドでだけ断る", () => {
  const short = [...NEEDED, "--conf", "--st", "paid"]
  assert.deepEqual(read(short), {
    source: "a.pdf",
    date: "d",
    confirm: true,
    state: "paid",
    unknown: [],
  })
  assert.deepEqual(read([...NEEDED, "--conf"], STRICT).unknown, ["--conf"])
  assert.equal(
    message([...NEEDED, "--cl", "x"]),
    "ambiguous option: --cl could match --client, --client-id"
  )

  assert.equal(read([...NEEDED, "--date", "e"]).unknown.length, 0)
  assert.equal(parse(SYNTAX, [...NEEDED, "--date", "e"]).values.date, "e")
  assert.equal(
    message([...NEEDED, "--date", "e"], STRICT),
    "argument --date: 指定できるのは1回だけです。"
  )
  assert.equal(parse(STRICT, [...NEEDED, "--confirm", "--confirm"]).values.confirm, true)
})

test("空の場所は、作業中のフォルダとみなさずに断る", () => {
  const syntax = {
    prog: "app",
    arguments: { folder: one("--folder", location("保存先を指定してください。")) },
  }
  assert.equal(parse(syntax, ["--folder", " a "]).values.folder, " a ")
  for (const blank of ["", " ", "　"]) {
    assert.throws(() => parse(syntax, ["--folder", blank]), {
      message: "argument --folder: 保存先を指定してください。",
    })
  }
})

test("コマンド名より後の語は、読み取らずに渡す", () => {
  const syntax = {
    prog: "app",
    arguments: { demo: flag("--demo") },
    commands: { list: "一覧", show: "表示" },
  }
  const { values, unknown, rest } = parse(syntax, ["--x", "--demo", "list", "--demo", "--", "-h"])
  assert.equal(values.demo, true)
  assert.deepEqual([unknown, rest], [["--x"], ["list", "--demo", "--", "-h"]])
  assert.throws(() => parse(syntax, ["--demo"]), {
    message: "the following arguments are required: action",
    usage: "usage: app [-h] [--demo] {list,show} ...",
  })
})

test("説明と書き方は、どの指定の途中でも表示できる", () => {
  for (const argv of [["-h"], ["--date", "d", "--help"], ["--bogus", "--he"]]) {
    assert.throws(
      () => read(argv),
      (error) => {
        assert.ok(error instanceof HelpRequest)
        const [usage, ...sections] = error.message.split("\n\n")
        assert.equal(
          usage,
          "usage: app check [-h] --date YYYY-MM-DD [--ids N [N ...]] [--pages PAGES [PAGES ...]] " +
            "[--client CLIENT | --client-id CLIENT_ID] [--state STATE] [--confirm] source"
        )
        assert.deepEqual(
          sections.map((section) => section.split("\n")[0]),
          ["positional arguments:", "options:"]
        )
        assert.match(error.message, /^ {2}--date YYYY-MM-DD {2,}振込指定日$/m)
        return true
      }
    )
  }
})
