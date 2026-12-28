/** APIと台帳が返すデータ。画面では照合・明細の集計・差額の計算を行わず、受け取った値を表示する。 */

import type { z } from "zod"
import type { senderSchema, statusSchema } from "./input"

export type Status = z.infer<typeof statusSchema>

export type Data = Record<string, unknown>

/** 請求書ごとに保存されたJSON Schemaの1項目。画面の入力欄はここから作る。 */
export interface Spec {
  title?: string
  description?: string
  type?: string | string[]
  enum?: unknown[]
  items?: Spec
  properties?: Record<string, Spec>
}

export interface Account {
  bank_code: string
  branch_code: string
  account_type: string
  account_number: string
}

export interface Customer extends Account {
  customer_id: string
  customer_name: string
  account_holder_kana: string
}

/** 全銀ファイルに記録する振込依頼人と出金口座。 */
export type Sender = z.infer<typeof senderSchema>

/** 支払う請求先。依頼人と、振込先を照合する顧客マスターを1社ごとに持つ。 */
export interface Client {
  id: number
  name: string
  /** 請求書の宛名に使われる、登録名以外の表記。 */
  aliases: string[]
  /** 未設定の間は全銀出力できない。 */
  sender: Sender | null
  revision: number
}

/** 請求書の宛名から決まった請求先。登録名か別名に一意に一致しないものは null（未分類）。 */
interface Assigned {
  client_id: number | null
  client_name: string | null
}

export interface Match {
  status: "matched" | "normalized" | "missing" | "unknown" | "ambiguous" | "mismatch"
  message: string
  customer: Customer | null
}

export interface Summary extends Assigned {
  id: number
  filename: string
  status: Status
  /** 支払い済みから、直前の出力済みに戻せる。 */
  can_restore_exported: boolean
  revision: number
  pages: number
  provider: string
  match_status: Match["status"]
  /** 請求書に書かれた宛名。 */
  recipient: string | null
  issuer: string | null
  invoice_number: string | null
  issued_on: string | null
  due_on: string | null
  total: number | null
  amount: number | null
  /** 直近の全銀出力。確認や修正のために状態を戻しても残る。 */
  batch_id: number | null
}

export interface Listing {
  invoices: Summary[]
  clients: Client[]
  provider: string
  demo: boolean
}

export interface Review extends Assigned {
  match: Match
  issues: string[]
  /** 修正が必要な項目名。issues の対象を画面で開くために使う。 */
  fields: string[]
  warning: string | null
  totals: { items: number | null; base: number | null; tax: number | null }
  /** 振込額 − 請求額 */
  difference: number | null
}

export interface Draft {
  data: Data
  amount: number | null
  memo: string
}

export interface Invoice extends Review, Draft {
  id: number
  filename: string
  pages: number
  provider: string
  status: Status
  can_restore_exported: boolean
  revision: number
  batch_id: number | null
  transfer_date: string | null
  source_path: string | null
  source_error: string | null
  schema: { properties: Record<string, Spec> }
  extracted: Data
  readings: Record<string, Data>
  reading_matches: Record<string, Match>
}

export interface Destinations {
  configured: string
  providers: string[]
}

export interface ReadingResult {
  id: number
  provider: string
  error: string | null
}

export interface FolderListing {
  folder: string
  parent: string | null
  children: { name: string; path: string }[]
}

/** ブラウザで選んだPDFの照合用の値。PDFの内容は送らない。 */
export interface PdfEntry {
  relative: string
  size: number
  digest: string
}

export type SourceFile =
  | { relative: string; path: string; digest: string; id?: number | null; error?: undefined }
  | { relative: string; error: string }

export type ImportMethod =
  { mode: "manual" } | { mode: "ai"; provider: string } | { mode: "json"; extracted: string }

export interface CustomerPreview {
  version: number
  previous: number
  count: number
  matched: number
  alerts: number
  reset: number
}

export interface Batch {
  id: number
  transfer_date: string
  count: number
  total: number
}

/** 出力した時点の請求書。その後に請求書を修正しても変わらない。 */
export type BatchInvoice = Pick<Summary, "id" | "issuer" | "invoice_number" | "filename" | "amount">

export interface BatchHistory extends Batch, Assigned {
  filename: string
  created_at: string
  invoices: BatchInvoice[]
}

export interface BatchRequest {
  items: { id: number; revision: number }[]
  client_id: number
  client_revision: number
  sender: Sender
  transfer_date: string
}

export interface BatchPreview extends Omit<Batch, "id"> {
  bytes: number
  /** 過去の全銀ファイルにも含まれている請求書の件数。 */
  reexport_count: number
  transfers: (Account & { issuer: string; account_holder_kana: string; amount: number })[]
}
