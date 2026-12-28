/**
 * 文字の種類。以前の検査と同じく、日本語の文字と全角の数字を含む。
 * inSet は [ ] の中に置く形。[\w-x] を別の範囲と読まずに誤りにするため、両端を \p{ } にする。
 */
const CLASSES = new Map([
  ["d", { alone: "\\p{Nd}", inSet: "\\p{Nd}" }],
  ["D", { alone: "\\P{Nd}", inSet: "\\P{Nd}" }],
  ["w", { alone: "[\\p{L}_\\p{N}]", inSet: "\\p{L}_\\p{N}" }],
  [
    "W",
    {
      alone: "[^\\p{L}_\\p{N}]",
      // 文字・数字・下線を除くすべて。
      inSet:
        "\\p{M}\\p{S}\\p{Z}\\u203f\\u2040\\u2054\\ufe33\\ufe34\\ufe4d-\\ufe4f\\uff3f" +
        "\\p{Pd}\\p{Ps}\\p{Pe}\\p{Pi}\\p{Pf}\\p{Po}\\p{C}",
    },
  ],
])

/**
 * スキーマの pattern を、以前の検査（Pythonの re）と同じ意味の正規表現にする。
 *
 * スキーマは請求書ごとに保存され、取り込んだ後は直せない。JavaScriptでは誤りになる書き方や、
 * 意味の変わる書き方のうち、よく使うものを書き換える。
 */
export function compilePattern(pattern: string): RegExp {
  // 先頭の (?i) は、JavaScriptではフラグで指定する。
  const ignoresCase = pattern.startsWith("(?i)")
  let inSet = false
  const source = pattern
    .slice(ignoresCase ? 4 : 0)
    .replace(/\\(.)|\(\?P<|[[\]]/gsu, (found, escaped?: string) => {
      if (found === "[" || found === "]") {
        inSet = found === "["
        return found
      }
      if (found === "(?P<") return inSet ? found : "(?<"
      if (!escaped) return found
      if (escaped === "A") return "^"
      if (escaped === "Z") return "$"
      const known = CLASSES.get(escaped)
      if (known) return inSet ? known.inSet : known.alone
      // 記号の前の不要な \ は、uフラグでは誤りになる。
      if (/[0-9A-Za-z^$\\.*+?()[\]{}|/]/.test(escaped)) return found
      return `\\u{${escaped.codePointAt(0)?.toString(16)}}`
    })
  return new RegExp(source, ignoresCase ? "iu" : "u")
}
