import type { PdfEntry } from "@invoice/schemas"

const MAX_PDF_BYTES = 25 * 1024 * 1024

export interface PickedFile {
  file: File
  /** 選んだフォルダからの相対パス。ファイル単体では名前だけになる。 */
  relative: string
}

export type Identified = PdfEntry | { relative: string; error: string }

function isPdf(name: string): boolean {
  return /\.pdf$/i.test(name)
}

export function pickedFiles(files: Iterable<File>): PickedFile[] {
  return Array.from(files, (file) => ({ file, relative: file.webkitRelativePath || file.name }))
}

async function visit(entry: FileSystemEntry, found: PickedFile[]): Promise<void> {
  if (entry.name.startsWith(".")) return
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // readEntries は一度で全件を返すとは限らない。
    for (;;) {
      const children = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject)
      )
      if (!children.length) return
      for (const child of children) await visit(child, found)
    }
  } else if (isPdf(entry.name)) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject)
    )
    found.push({ file, relative: entry.fullPath.replace(/^\//, "") })
  }
}

/** ドロップの参照はイベント中しか読めないため、同期部分で必要なものを取り出す。 */
export function droppedFiles(transfer: DataTransfer): Promise<PickedFile[]> {
  const entries = Array.from(transfer.items, (item) => item.webkitGetAsEntry?.() ?? null).filter(
    (entry) => entry !== null
  )
  if (!entries.length) return Promise.resolve(pickedFiles(transfer.files))
  return (async () => {
    const found: PickedFile[] = []
    for (const entry of entries) await visit(entry, found)
    return found
  })()
}

/** 原本フォルダと照合する値をブラウザ内で求める。PDF以外と隠しファイルは対象にしない。 */
export async function identifyPdf({ file, relative }: PickedFile): Promise<Identified | null> {
  if (!isPdf(relative) || relative.split("/").some((part) => part.startsWith("."))) return null
  if (!file.size || file.size > MAX_PDF_BYTES) {
    return { relative, error: "PDFは空でない25MB以内のファイルを選択してください。" }
  }
  try {
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer())
    const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0"))
    return { relative, size: file.size, digest: digest.join("") }
  } catch {
    return { relative, error: "PDFを読み込めません。ファイルを選び直してください。" }
  }
}

/** JSONとスキーマのファイルを、文字化けを見逃さずに読む。 */
export async function readUtf8(file: File): Promise<string> {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new Error(`${file.name} を読み込めません。UTF-8で保存したファイルを選択してください。`)
  }
}
