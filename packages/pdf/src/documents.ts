/** PDFの表示面だけを使う。原本のテキスト層・メタデータはモデルに渡さない。 */

import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs"
import { extname } from "node:path"
import { promisify } from "node:util"

import { LookupError, ValidationError } from "@invoice/schemas"

export const MAX_PDF_BYTES = 25 * 1024 * 1024
export const MAX_PAGES = 16
export const MAX_RASTER_BYTES = 48 * 1024 * 1024

const CHUNK_BYTES = 1024 * 1024
const PNG_SIGNATURE = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
const RASTER_ERROR = "描画後のページ画像が48MBを超えました。"

const run = promisify(execFile)

export function isPdfName(name: string): boolean {
  return extname(name).toLowerCase() === ".pdf"
}

/** 階層ごとの文字コード順。 */
export function comparePaths(left: string, right: string): number {
  const key = (path: string) => Buffer.from(path.replaceAll("/", "\0"))
  return Buffer.compare(key(left), key(right))
}

/** 指定されたPDF、またはフォルダの配下にあるPDF。隠しファイルとシンボリックリンクは除く。 */
export function pdfFiles(path: string): string[] {
  const info = statSync(path, { throwIfNoEntry: false })
  if (info?.isFile() && isPdfName(path)) return [path]
  const found = info?.isDirectory() ? [...pdfsIn(realpathSync.native(path))] : []
  if (found.length) return found.sort(comparePaths)
  throw new ValidationError("PDFファイル、またはPDFが入ったフォルダを指定してください。")
}

function* pdfsIn(folder: string): Generator<string> {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch (error) {
    // 権限のない下位フォルダは飛ばす。
    if (errorCode(error) === "EACCES") return
    throw error
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue
    const path = folder === "/" ? `/${entry.name}` : `${folder}/${entry.name}`
    if (entry.isDirectory()) yield* pdfsIn(path)
    else if (entry.isFile() && isPdfName(entry.name)) yield path
  }
}

export function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined
  return typeof error.code === "string" ? error.code : undefined
}

/** 上限を1バイトだけ超えるところまで読む。大きすぎるファイルは fingerprint が断る。 */
export function readPdf(path: string): Buffer {
  const fd = openSync(path, "r")
  try {
    return readLimited(fd)
  } finally {
    closeSync(fd)
  }
}

export function readLimited(fd: number): Buffer {
  const chunks: Buffer[] = []
  let left = MAX_PDF_BYTES + 1
  while (left > 0) {
    const chunk = Buffer.allocUnsafe(Math.min(left, CHUNK_BYTES))
    const count = readSync(fd, chunk)
    if (count === 0) break
    chunks.push(chunk.subarray(0, count))
    left -= count
  }
  return Buffer.concat(chunks)
}

export function fingerprint(pdf: Buffer): string {
  if (pdf.length > MAX_PDF_BYTES) throw new ValidationError("ファイルの上限は25MBです。")
  if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw new ValidationError("PDFを認識できません。ファイルの形式を確認してください。")
  }
  return createHash("sha256").update(pdf).digest("hex")
}

async function poppler(command: string, args: string[], pdf: Buffer): Promise<Buffer> {
  try {
    const running = run(command, args, {
      encoding: "buffer",
      env: { ...process.env, LC_ALL: "C" },
      timeout: 60_000,
      killSignal: "SIGKILL",
      maxBuffer: MAX_RASTER_BYTES,
    })
    // コマンドが読み終える前に終わると、書き込みも失敗する。成否は終了の状態で判断する。
    running.child.stdin?.on("error", () => {}).end(pdf)
    return (await running).stdout
  } catch (error) {
    switch (errorCode(error)) {
      case "ENOENT":
        throw new ValidationError("Popplerのpdfinfoとpdftoppmをインストールしてください。")
      case "ERR_CHILD_PROCESS_STDIO_MAXBUFFER":
        throw new ValidationError(RASTER_ERROR)
    }
    if (error instanceof Error && "killed" in error && error.killed) {
      throw new ValidationError("PDFの読み込みがタイムアウトしました。")
    }
    throw new ValidationError("PDFを開けません。破損やパスワード設定を確認してください。")
  }
}

/** 標準入力から描画する。閲覧時は指定ページだけをメモリに展開する。描画中も、ほかの要求に応答できる。 */
export async function renderPdf(pdf: Buffer, page?: number | null): Promise<Buffer[]> {
  fingerprint(pdf)
  const info = (await poppler("pdfinfo", ["-"], pdf)).toString("latin1")
  const count = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1])
  if (!(count >= 1 && count <= MAX_PAGES)) {
    throw new ValidationError(`1ファイルにつき1〜${MAX_PAGES}ページに対応しています。`)
  }
  if (page != null && !(Number.isInteger(page) && page >= 1 && page <= count)) {
    throw new LookupError("指定のページがありません。")
  }
  const numbers = page == null ? Array.from({ length: count }, (_, index) => index + 1) : [page]
  const images: Buffer[] = []
  let size = 0
  for (const number of numbers) {
    const only = ["-f", String(number), "-l", String(number), "-singlefile"]
    const image = await poppler("pdftoppm", [...only, "-scale-to", "1950", "-png", "-"], pdf)
    if (!image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      throw new ValidationError(`${number}ページ目を画像にできませんでした。`)
    }
    size += image.length
    if (size > MAX_RASTER_BYTES) throw new ValidationError(RASTER_ERROR)
    images.push(image)
  }
  return images
}
