/** CLIと画面で共通の取り込みと追加読取。 */
import { realpathSync } from "node:fs"
import { basename } from "node:path"
import { fingerprint, readPdf, renderPdf, verifiedPdf } from "@invoice/pdf"
import { isPrintable, ValidationError, type Data } from "@invoice/schemas"
import { blankData, loadSchema, type InvoiceSchema } from "@invoice/schemas/server"
import { applicationRoot, type Settings } from "./settings"
import type { Store } from "./store"

export interface IngestOptions {
  /** ai はページ画像を設定中のAIへ送る。manual は空欄、json は supplied の内容で登録する。 */
  mode: "manual" | "ai" | "json"
  supplied?: Data
  /** 省略すると、設定にあるスキーマを使う。 */
  schema?: InvoiceSchema
  /** 画面で照合したときのSHA-256。root を指定するときは必ず渡す。 */
  expected_digest?: string
  /** 原本フォルダ。指定すると、配下にある照合済みのPDFだけを取り込む。 */
  root?: string
}

let last: Promise<unknown> = Promise.resolve()

/** 1件ずつ順に処理し、同じPDFを同時にAIへ送らない。 */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = last.then(work)
  last = result.catch(() => undefined)
  return result
}

/** AIにはページ画像とスキーマだけを渡す。原本のパス、編集値、請求先、顧客の情報は渡さない。 */
async function readPages(settings: Settings, pages: Buffer[], schema: object): Promise<Data> {
  const { provider, model, antigravity_mode, project, location } = settings
  const root = applicationRoot()
  // AIを使わない操作では読み込まない。
  const { extract } = await import("@invoice/ai")
  return extract(pages, schema, { provider, model, antigravity_mode, project, location, root })
}

/** 選択したAIに同一のページとスキーマを渡し、結果を比較用に保存する。編集値は変えない。 */
export function compare(store: Store, settings: Settings, invoiceId: number): Promise<void> {
  return inTurn(async () => {
    const { schema } = store.get(invoiceId)
    const pages = await store.renderPages(invoiceId)
    store.recordReading(
      invoiceId,
      settings.provider_label,
      await readPages(settings, pages, schema)
    )
  })
}

/** 指定した場所のPDF。シンボリックリンクは、実際の場所に置き換える。 */
function open(path: string): { path: string; pdf: Buffer } {
  try {
    const actual = realpathSync.native(path)
    return { path: actual, pdf: readPdf(actual) }
  } catch {
    throw new ValidationError("PDFを開けません。保存場所とアクセス権限を確認してください。")
  }
}

/** PDFを1件取り込み、請求書の番号と、新しく登録したかどうかを返す。 */
export async function ingest(
  store: Store,
  settings: Settings,
  source: string,
  { mode, supplied, schema, expected_digest, root }: IngestOptions
): Promise<[number, boolean]> {
  if (root !== undefined && !expected_digest) {
    throw new ValidationError("原本フォルダでPDFを照合してください。")
  }
  const { path, pdf } =
    root === undefined
      ? open(source)
      : { path: source, pdf: verifiedPdf(source, expected_digest, root) }
  const name = basename(path)
  if (!name.toLowerCase().endsWith(".pdf") || name.length > 255 || !isPrintable(name)) {
    throw new ValidationError("PDFファイルの名前を確認してください。")
  }
  const digest = fingerprint(pdf)
  return inTurn(async () => {
    const existing = store.linkExisting(path, digest)
    if (existing !== null) return [existing, false]
    const applied = schema ?? loadSchema(settings.schema_file)
    const pages = await renderPdf(pdf)
    const add = (data: Data, provider: string) =>
      store.add(path, digest, pages.length, data, applied, provider)
    if (mode === "ai") {
      return add(await readPages(settings, pages, applied), settings.provider_label)
    }
    if (mode === "manual") return add(blankData(applied), "手入力")
    if (mode === "json" && supplied) return add(supplied, "JSON取込")
    throw new ValidationError("取り込み方法を選択してください。")
  })
}
