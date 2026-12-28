/** 引用符の対応を厳しく検査するCSVの読み取り。 */

/** 1つの欄の上限。引用符を閉じ忘れたときに、離れた行まで読み進めずに止める。 */
const MAX_CELL = 131_072

const NEWLINE = /\r\n|\r|\n/g

function newlines(text: string): number {
  return text.match(NEWLINE)?.length ?? 0
}

/** 読み取れなくなった行。引用符の中の改行も1行に数える。 */
export class CsvError extends Error {
  constructor(readonly line: number) {
    super(`CSVの${line}行目を読み取れません。`)
  }
}

/** line は、この行の最後の欄がある行の番号。 */
export interface CsvRow {
  line: number
  cells: string[]
}

export function* readCsv(text: string): Generator<CsvRow> {
  const plain = /[^,\r\n]*/y
  const end = /\r\n|\r|\n|$/y
  let line = 1
  let at = 0

  /** 現在の位置にある欄を読み、その直後に進む。 */
  function readCell(): string {
    if (text[at] !== '"') {
      plain.lastIndex = at
      const cell = plain.exec(text)?.[0] ?? ""
      if (cell.length > MAX_CELL) throw new CsvError(line)
      at += cell.length
      return cell
    }
    let cell = ""
    for (;;) {
      const start = at + 1
      const quote = text.indexOf('"', start)
      const room = MAX_CELL - cell.length
      if (quote < 0 || quote - start > room) {
        const read = text.slice(start, start + room + 1).replace(/(?:\r\n|[\r\n])$/, "")
        throw new CsvError(line + newlines(read))
      }
      const part = text.slice(start, quote)
      line += newlines(part)
      cell += part
      at = quote + 1
      if (text[at] !== '"') return cell
      // 引用符の中の "" は、引用符1つを表す。
      cell += '"'
    }
  }

  while (at < text.length) {
    const cells = [readCell()]
    while (text[at] === ",") {
      at += 1
      cells.push(readCell())
    }
    end.lastIndex = at
    const newline = end.exec(text)
    if (!newline) throw new CsvError(line)
    yield { line, cells }
    at += newline[0].length
    line += 1
  }
}
