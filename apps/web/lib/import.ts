import type { PdfEntry, SourceFile } from "@invoice/schemas"

import { api } from "./api"
import type { Identified } from "./pdf"

/** 1回の照合で送る件数。要求の上限（256 KiB）に収める。 */
const RESOLVE_CHUNK = 100

interface ReadyFile {
  relative: string
  path: string
  digest: string
  /** 登録済みの請求書の番号。ブラウザで選んだPDFでは、取り込むまで分からない。 */
  id?: number | null
}

export interface ExcludedFile {
  relative: string
  reason: string
}

export interface Candidates {
  ready: ReadyFile[]
  excluded: ExcludedFile[]
}

export const NO_CANDIDATES: Candidates = { ready: [], excluded: [] }

/** 取り込めるPDFと対象外の理由に分ける。同じ内容は1件にまとめる。 */
export function sortOut(files: SourceFile[]): Candidates {
  const seen = new Set<string>()
  const ready: ReadyFile[] = []
  const excluded: ExcludedFile[] = []
  for (const file of files) {
    if (file.error !== undefined) {
      excluded.push({ relative: file.relative, reason: file.error })
    } else if (seen.has(file.digest)) {
      excluded.push({ relative: file.relative, reason: "同じ内容を選択済みです。" })
    } else {
      seen.add(file.digest)
      ready.push(file)
    }
  }
  return { ready, excluded }
}

/** ブラウザで選んだPDFを原本フォルダの実体と照合する。送るのは名前・サイズ・ハッシュだけ。 */
export async function resolveEntries(folder: string, entries: Identified[]): Promise<Candidates> {
  const valid = entries.filter((entry): entry is PdfEntry => !("error" in entry))
  const files: SourceFile[] = []
  for (let start = 0; start < valid.length; start += RESOLVE_CHUNK) {
    const chunk = valid.slice(start, start + RESOLVE_CHUNK)
    files.push(...(await api.resolve(folder, chunk)).files)
  }
  return sortOut([...files, ...entries.filter((entry) => "error" in entry)])
}
