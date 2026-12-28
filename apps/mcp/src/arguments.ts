/** コマンドの指定を読み取る。規則と誤りの文は、以前のコマンドが使っていた argparse に合わせる。 */

export interface Argument<T> {
  /** --client-id のようなオプション。- で始まらなければ、順番で決まる引数。 */
  name: string
  help: string
  /** 説明に使う、値の名前。 */
  metavar: string
  takes: "none" | "one" | "many"
  required: boolean
  initial: T
  read(words: string[], previous: T): T
}

export type Arguments = Record<string, Argument<unknown>>

/** 指定を読み取った結果。必須でない引数を省くと undefined になる。 */
export type Values<A extends Arguments> = {
  [K in keyof A]: A[K] extends Argument<infer T> ? T : never
}

export interface Syntax<A extends Arguments = Arguments> {
  prog: string
  description?: string
  arguments: A
  /** 同時に指定できない引数。required なら、どれか1つが必要になる。 */
  exclusive?: { names: string[]; required?: boolean }
  /**
   * --conf のように省いた名前と、1つだけの値の2回目の指定を断る。後の値だけを使うと、
   * 違う会社や振込日で出力できてしまう。
   */
  strict?: boolean
  /** 後に続くコマンドと、その説明。 */
  commands?: Record<string, string>
}

/** 指定の誤り。usage は、誤りのあったコマンドの書き方。 */
export class UsageError extends Error {
  readonly prog: string
  readonly usage: string

  constructor(message: string, syntax: Syntax) {
    super(message)
    this.prog = syntax.prog
    this.usage = usage(syntax)
  }
}

/** -h か --help の指定。message は表示する説明。 */
export class HelpRequest extends Error {}

/** 値の不備。どの引数かは、読み取る側が添える。 */
class ValueError extends Error {}

interface Details {
  help?: string
  metavar?: string
  required?: boolean
}

function details(name: string, { help = "", metavar, required = false }: Details) {
  const own = name.startsWith("-") ? name.slice(2).replaceAll("-", "_").toUpperCase() : name
  return { name, help, metavar: metavar ?? own, required }
}

export function flag(name: string, given: Details = {}): Argument<boolean> {
  return { ...details(name, given), takes: "none", initial: false, read: () => true }
}

export function one<T>(
  name: string,
  convert: (word: string) => T,
  given: Details & { required: true }
): Argument<T>
export function one<T>(
  name: string,
  convert: (word: string) => T,
  given?: Details
): Argument<T | undefined>
export function one<T>(
  name: string,
  convert: (word: string) => T,
  given: Details = {}
): Argument<T | undefined> {
  return {
    ...details(name, given),
    takes: "one",
    initial: undefined,
    read: ([word = ""]) => convert(word),
  }
}

type ManyDetails = Details & {
  /** 繰り返した指定を合わせる。なければ、後の指定だけを使う。 */
  extend?: boolean
}

export function many<T>(
  name: string,
  convert: (word: string) => T,
  given: ManyDetails & { required: true }
): Argument<T[]>
export function many<T>(
  name: string,
  convert: (word: string) => T,
  given?: ManyDetails
): Argument<T[] | undefined>
export function many<T>(
  name: string,
  convert: (word: string) => T,
  { extend = false, ...given }: ManyDetails = {}
): Argument<T[] | undefined> {
  return {
    ...details(name, given),
    takes: "many",
    initial: undefined,
    read: (words, previous = []) => [...(extend ? previous : []), ...words.map(convert)],
  }
}

export function text(word: string): string {
  return word
}

export function integer(word: string): number {
  if (!/^[+-]?[0-9]+$/.test(word)) throw new ValueError(`invalid int value: '${word}'`)
  return Number(word)
}

/** 請求先・請求書・出力の番号。 */
export function identifier(word: string): number {
  if (!/^[0-9]+$/.test(word) || Number(word) < 1) {
    throw new ValueError("1以上の整数を指定してください。")
  }
  return Number(word)
}

/** 空の文字列は作業中のフォルダを指すため、未設定の変数などを場所の指定とみなさない。 */
export function location(message: string): (word: string) => string {
  return (word) => {
    if (!word.trim()) throw new ValueError(message)
    return word
  }
}

export function choice<T extends string>(choices: readonly T[]): (word: string) => T {
  return (word) => {
    const found = choices.find((value) => value === word)
    if (!found)
      throw new ValueError(`invalid choice: '${word}' (choose from ${choices.join(", ")})`)
    return found
  }
}

function isOption({ name }: Argument<unknown>): boolean {
  return name.startsWith("-")
}

function form(argument: Argument<unknown>): string {
  const { name, metavar, takes } = argument
  if (!isOption(argument)) return metavar
  if (takes === "none") return name
  return takes === "one" ? `${name} ${metavar}` : `${name} ${metavar} [${metavar} ...]`
}

export function usage({ prog, exclusive, commands, ...syntax }: Syntax): string {
  const rivals = exclusive?.names.map((key) => syntax.arguments[key]!) ?? []
  const options: string[] = []
  const last: string[] = []
  for (const argument of Object.values(syntax.arguments)) {
    if (!isOption(argument)) last.push(form(argument))
    else if (argument === rivals[0]) {
      const forms = rivals.map(form).join(" | ")
      options.push(exclusive?.required ? `(${forms})` : `[${forms}]`)
    } else if (!rivals.includes(argument)) {
      options.push(argument.required ? form(argument) : `[${form(argument)}]`)
    }
  }
  if (commands) last.push(`{${Object.keys(commands).join(",")}}`, "...")
  return ["usage:", prog, "[-h]", ...options, ...last].join(" ")
}

function section(title: string, rows: (readonly [string, string])[]): string {
  const width = Math.min(24, Math.max(...rows.map(([name]) => name.length + 4)))
  const lines = rows.map(([name, about]) => {
    const start = `  ${name}`.padEnd(width)
    // 長い名前の説明は、次の行にそろえて書く。
    return start.length > width || start.endsWith(name)
      ? `${start}\n${" ".repeat(width)}${about}`
      : start + about
  })
  return [`${title}:`, ...lines.map((line) => line.trimEnd())].join("\n")
}

function help(syntax: Syntax): string {
  const all = Object.values(syntax.arguments)
  const rows = (found: Argument<unknown>[]) =>
    found.map((argument) => [form(argument), argument.help] as const)
  const positional = rows(all.filter((argument) => !isOption(argument)))
  return [
    usage(syntax),
    ...(syntax.description ? [syntax.description] : []),
    ...(syntax.commands ? [section("commands", Object.entries(syntax.commands))] : []),
    ...(positional.length ? [section("positional arguments", positional)] : []),
    section("options", [
      ["-h, --help", "show this help message and exit"],
      ...rows(all.filter(isOption)),
    ]),
  ].join("\n\n")
}

/**
 * 指定を先頭から読み取る。unknown は、どの引数にも当てはまらない語。
 *
 * commands があれば最初のコマンド名で止まり、その語から後を rest に返す。
 */
export function parse<A extends Arguments>(
  syntax: Syntax<A>,
  argv: string[]
): { values: Values<A>; unknown: string[]; rest: string[] } {
  const { exclusive, commands, strict } = syntax
  const all = Object.entries<Argument<unknown>>(syntax.arguments)
  const positional = all.filter(([, argument]) => !isOption(argument))
  const names = ["-h", "--help", ...all.flatMap(([, it]) => (isOption(it) ? it.name : []))]
  const values = new Map(all.map(([key, { initial }]) => [key, initial]))
  const seen = new Set<string>()

  function fail(message: string): never {
    throw new UsageError(message, syntax)
  }

  /** 語が指すオプションの名前と、= で続けた値。値として扱う語なら undefined。 */
  function option(word: string): { name?: string; inline?: string } | undefined {
    const [, name = "", inline] = /^(-[^=]+)(?:=(.*))?$/s.exec(word) ?? []
    if (!name) return undefined
    if (names.includes(name)) return { name, inline }
    if (!strict && name.startsWith("--")) {
      const near = names.filter((candidate) => candidate.startsWith(name))
      if (near.length > 1) fail(`ambiguous option: ${word} could match ${near.join(", ")}`)
      if (near[0]) return { name: near[0], inline }
    }
    // 負の数と、空白を含む文は、オプションの書き間違いではなく値とみなす。
    return /^-[0-9]*\.?[0-9]+$/.test(word) || word.includes(" ") ? undefined : {}
  }

  function take(key: string, argument: Argument<unknown>, words: string[]): void {
    const title = `argument ${argument.name}`
    try {
      values.set(key, argument.read(words, values.get(key)))
    } catch (error) {
      if (error instanceof ValueError) fail(`${title}: ${error.message}`)
      throw error
    }
    const rival = exclusive?.names.includes(key)
      ? exclusive.names.find((other) => other !== key && seen.has(other))
      : undefined
    if (rival) fail(`${title}: not allowed with argument ${syntax.arguments[rival]!.name}`)
    if (strict && argument.takes === "one" && seen.has(key)) {
      fail(`${title}: 指定できるのは1回だけです。`)
    }
    seen.add(key)
  }

  const unknown: string[] = []
  let rest: string[] = []
  // 残りの語。-- より後は、- で始まっていても値とみなす。
  const words = [...argv]
  let literal = false
  for (let word = words.shift(); word !== undefined; word = words.shift()) {
    if (word === "--" && !literal) {
      literal = true
      continue
    }
    const given = literal ? undefined : option(word)
    if (!given) {
      if (commands) {
        rest = [word, ...words]
        break
      }
      const expected = positional.shift()
      if (expected) take(...expected, [word])
      else unknown.push(word)
      continue
    }
    const { name, inline } = given
    if (name === "-h" || name === "--help") throw new HelpRequest(help(syntax))
    const found = all.find(([, argument]) => argument.name === name)
    if (!found) {
      unknown.push(word)
      continue
    }
    const [key, argument] = found
    if (argument.takes === "none") {
      if (inline !== undefined) fail(`argument ${name}: ignored explicit argument '${inline}'`)
      take(key, argument, [])
      continue
    }
    const end = words.findIndex((next) => next === "--" || option(next))
    const available = end < 0 ? words.length : end
    if (inline === undefined && !available) {
      const count = argument.takes === "one" ? "one argument" : "at least one argument"
      fail(`argument ${name}: expected ${count}`)
    }
    const count = argument.takes === "one" ? 1 : available
    take(key, argument, inline === undefined ? words.splice(0, count) : [inline])
  }

  const missing = all.filter(([key, { required }]) => required && !seen.has(key))
  const titles = missing.map(([, { name }]) => name)
  if (commands && !rest.length) titles.push("action")
  if (titles.length) fail(`the following arguments are required: ${titles.join(", ")}`)
  if (exclusive?.required && !exclusive.names.some((key) => seen.has(key))) {
    const rivals = exclusive.names.map((key) => syntax.arguments[key]!.name)
    fail(`one of the arguments ${rivals.join(" ")} is required`)
  }
  return { values: Object.fromEntries(values) as Values<A>, unknown, rest }
}
