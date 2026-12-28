/**
 * AIが画面を使わずに呼ぶ操作。検査、全銀ファイルの作成、履歴は画面と同じ Store に任せる。
 *
 * 結果に口座と依頼人の情報は含めない。確認の完了と支払い済みの記録は、人が画面で行う。
 */

import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { Conflict, LookupError, ValidationError } from "@invoice/schemas"
import type { Client, Status, Summary } from "@invoice/schemas"

import { STATUS_LABELS, listInvoices } from "./list.ts"
import type { Settings } from "./settings.ts"
import type { Store } from "./store.ts"

/** 引数は外から届くため、型を決めつけずに受け取って検査する。null は省略と同じ。 */
export interface ListOptions {
  client_id?: unknown
  status?: unknown
  unassigned?: unknown
  query?: unknown
}

export interface PreviewOptions {
  client_id: unknown
  transfer_date: unknown
  invoice_ids?: unknown
}

export interface ExportOptions extends PreviewOptions {
  preview_id: unknown
  confirmed: unknown
  allow_reexport?: unknown
}

/** 伝えてよい文だけにした不備。code は conflict / invalid / not_found / unavailable。 */
export interface Problem {
  error: string
  code: string
}

/**
 * 不備を画面と同じ文で伝える。OSやSQLiteが返した文は、パスや値を含むため使わない。
 * プログラムの誤りとみられる例外では undefined を返す。
 */
export function describe(error: unknown): Problem | undefined {
  if (error instanceof Conflict) return { error: error.message, code: "conflict" }
  if (error instanceof ValidationError) return { error: error.message, code: "invalid" }
  if (error instanceof LookupError) return { error: error.message, code: "not_found" }
  if (error instanceof SyntaxError) {
    return { error: "入力データを読み込めません。", code: "invalid" }
  }
  if (error instanceof RangeError) {
    return { error: "数値または入力データの構造を確認してください。", code: "invalid" }
  }
  if (!(error instanceof Error)) return undefined
  if (/^SQLITE_/.test(errorCode(error)) || ("errno" in error && "syscall" in error)) {
    return {
      error: "データにアクセスできません。保存先と空き容量を確認してください。",
      code: "unavailable",
    }
  }
  // SQLiteの例外は、問い合わせの内容を付けた別の例外に包まれて届くことがある。
  return describe(error.cause)
}

/**
 * 想定外の失敗を記録するときに使う、例外の種類。例外の文とスタックは、引数、パス、SQLに渡した
 * 値を含むことがあるため、手元のログにも残さない。
 */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return typeof error
  const { name } = error.constructor
  return error.cause instanceof Error ? `${name} < ${errorKind(error.cause)}` : name
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : ""
}

function checkId(value: unknown, title: string): asserts value is number {
  // 正確に表せない大きさの番号は別の番号に丸められるため、検索する前に断る。
  if (!Number.isSafeInteger(value) || Number(value) < 1) {
    throw new ValidationError(`${title}は1以上の整数で指定してください。`)
  }
}

function isStatus(value: unknown): value is Status {
  return typeof value === "string" && Object.hasOwn(STATUS_LABELS, value)
}

/** 一度も出力していない確認済み。対象を指定しない全銀出力に含める。 */
function unexported(row: Summary): boolean {
  return row.status === "approved" && row.batch_id === null
}

/** 状態ごとの件数。確認済みは、出力したことがあるかどうかで分ける。 */
function counts(rows: Summary[]) {
  const found = {
    draft: 0,
    approved_unexported: 0,
    approved_exported_before: 0,
    exported: 0,
    paid: 0,
  }
  for (const row of rows) {
    if (row.status !== "approved") found[row.status] += 1
    else if (unexported(row)) found.approved_unexported += 1
    else found.approved_exported_before += 1
  }
  return found
}

function sum(rows: Summary[], key: "amount" | "total"): number {
  return rows.reduce((total, row) => total + (row[key] ?? 0), 0)
}

function unassignedCount(rows: { client_id: number | null }[]): number {
  return rows.filter((row) => row.client_id === null).length
}

/** 絶対パスにして、存在するところまでシンボリックリンクをたどる。 */
function resolved(target: string): string {
  const absolute = path.resolve(target)
  try {
    return fs.realpathSync(absolute)
  } catch {
    const parent = path.dirname(absolute)
    return parent === absolute ? absolute : path.join(resolved(parent), path.basename(absolute))
  }
}

/** シェルを通さずに渡された ~ を、ホームフォルダとして扱う。 */
function expandHome(target: string): string {
  return /^~(?=\/|$)/.test(target) ? path.join(os.homedir(), target.slice(1)) : target
}

/**
 * 本人だけが読める新しいファイルを作る。既存のファイルやリンクには書き込まない。
 *
 * 同じフォルダの隠しファイルに書き終えてから名前を付ける。途中で強制終了しても、書きかけの
 * 内容が、銀行に渡せるファイルとして見えることはない。
 */
function writeNew(target: string, content: Buffer): boolean {
  const draft = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(draft, content, { flag: "wx", mode: 0o600, flush: true })
    fs.linkSync(draft, target)
    return true
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error
    // 前に保存した同じ内容のファイルは、そのまま使える。
    if (!fs.lstatSync(target).isFile() || !fs.readFileSync(target).equals(content)) {
      throw new ValidationError(
        `同じ名前の別のファイルがあるため、保存していません。移動してください。${target}`
      )
    }
    return false
  } finally {
    fs.rmSync(draft, { force: true })
  }
}

/** 引数と結果はJSONにできる値だけを使う。不備は ValidationError などの例外で返す。 */
export class InvoiceTools {
  readonly store: Store
  readonly settings: Pick<Settings, "newline">
  readonly outputDir: string

  /** 全銀ファイルの保存先を省略すると、台帳と同じ場所の exports を使う。 */
  constructor(store: Store, settings: Pick<Settings, "newline">, outputDir?: string) {
    this.store = store
    this.settings = settings
    this.outputDir = resolved(
      outputDir === undefined
        ? path.join(path.dirname(store.path), "exports")
        : expandHome(outputDir)
    )
  }

  /**
   * 登録済みの請求先と、状態ごとの請求書の件数。依頼人は設定の有無だけを返す。
   *
   * approved_unexported_amount は、一度も出力していない確認済みの振込額の合計。
   */
  listClients() {
    const rows = this.store.summaries()
    return {
      clients: this.store.clients().map((client) => {
        const owned = rows.filter((row) => row.client_id === client.id)
        return {
          id: client.id,
          name: client.name,
          aliases: client.aliases,
          sender_configured: client.sender !== null,
          invoice_counts: counts(owned),
          approved_unexported_amount: sum(owned.filter(unexported), "amount"),
        }
      }),
      unassigned_count: unassignedCount(rows),
      demo: this.store.demo,
    }
  }

  /**
   * 請求書の状態と金額。amount は振込額、total は請求額、batch_id は最後の出力番号。
   *
   * unassigned は請求先が未分類の請求書だけに絞る。query は請求元、請求先、宛名、請求番号、
   * ファイル名から探す。amount_sum と total_sum は、返した請求書の入力済みの金額の合計。
   */
  listInvoice(options: ListOptions = {}) {
    const { client_id = null, status = null, unassigned = false, query = null } = options
    if (typeof unassigned !== "boolean") {
      throw new ValidationError("未分類だけに絞るかどうかは true か false で指定してください。")
    }
    if (unassigned && client_id !== null) {
      throw new ValidationError("請求先と未分類は同時に指定できません。")
    }
    const company = client_id === null ? "all" : this.client(client_id).id
    if (status !== null && !isStatus(status)) {
      const names = Object.keys(STATUS_LABELS).join(" / ")
      throw new ValidationError(`状態は ${names} のいずれかで指定してください。`)
    }
    if (query !== null && typeof query !== "string") {
      throw new ValidationError("検索する文字を指定してください。")
    }
    const invoices = listInvoices(this.store.summaries(), {
      client: unassigned ? null : company,
      status: status ?? "all",
      query: query ?? "",
    })
    return {
      invoices,
      count: invoices.length,
      amount_sum: sum(invoices, "amount"),
      total_sum: sum(invoices, "total"),
      demo: this.store.demo,
    }
  }

  /**
   * 1社分の全銀出力を検査し、確定に使う preview_id を返す。何も保存しない。
   *
   * invoice_ids を省略すると、その会社の確認済みのうち、一度も出力していないものだけを対象に
   * する。total は振込額の合計。past_exports のある請求書は再出力になる。
   */
  previewZengin(options: PreviewOptions) {
    return this.prepare(options).preview
  }

  /**
   * 確認したプレビューと同じ内容で全銀ファイルを作り、対象の請求書を出力済みにする。
   *
   * 銀行には送信しない。saved が false のときは出力の記録だけが残っているため、もう一度作成
   * せず、batch_id で再取得する。
   */
  exportZengin(options: ExportOptions) {
    const { preview_id, confirmed, allow_reexport = false } = options
    if (confirmed !== true) {
      throw new ValidationError(
        "プレビューの内容を確かめてから、出力の確認を true にしてください。"
      )
    }
    if (typeof allow_reexport !== "boolean") {
      throw new ValidationError("再出力を認めるかどうかは true か false で指定してください。")
    }
    const { request, preview } = this.prepare(options)
    if (preview.preview_id !== preview_id) {
      throw new Conflict(
        "確認したプレビューと、いまの対象、金額、設定、振込指定日のいずれかが異なります。" +
          "もう一度プレビューして、内容を確認してください。"
      )
    }
    // 保存できないことが分かる場合は、出力を記録する前に止める。
    const planned = path.join(this.folder(), this.store.nextFilename(preview.transfer_date))
    if (fs.lstatSync(planned, { throwIfNoEntry: false })) {
      throw new ValidationError(
        `保存先に同じ名前のファイルがあるため、出力していません。移動してください。${planned}`
      )
    }
    // プレビューの後に請求書か設定が変わっていれば、版の違いで断られる。
    const result = this.store.batch({ ...request, commit: true, allow_reexport })
    const created = {
      batch_id: result.id,
      client_id: preview.client_id,
      client_name: preview.client_name,
      transfer_date: preview.transfer_date,
      invoice_ids: preview.invoice_ids,
      demo: preview.demo,
      count: result.count,
      total: result.total,
      bytes: result.bytes,
      reexport_count: result.reexport_count,
    }
    try {
      return { ...created, path: this.save(result.id).path, saved: true as const }
    } catch (error) {
      // 例外にすると、作成に失敗したように見えて二重に出力されるおそれがある。
      // 利用者に向けた文だけを添え、OSやSQLiteが返した文は含めない。
      const reason = error instanceof ValidationError ? error.message : ""
      return {
        ...created,
        path: null,
        saved: false as const,
        message:
          `出力番号${result.id}として記録しましたが、ファイルを保存できませんでした。` +
          `もう一度作成せず、保存先と空き容量を確認してから再取得してください。${reason}`,
      }
    }
  }

  /**
   * 全銀ファイルの出力履歴。会社名、請求書、振込額は出力した時点の記録。
   *
   * unassigned_count は、会社の記録がない以前の出力の件数。会社で絞ると含まれない。
   */
  listExports(clientId: unknown = null) {
    if (clientId !== null) this.client(clientId)
    const history = this.store.history()
    const exports = history
      .filter((entry) => clientId === null || entry.client_id === clientId)
      .map((entry) => ({ batch_id: entry.id, ...entry }))
    return {
      exports,
      count: exports.length,
      unassigned_count: unassignedCount(history),
      demo: this.store.demo,
    }
  }

  /** 作成済みの全銀ファイルを、作り直さずに保存する。同じ内容で保存済みならその場所を返す。 */
  downloadZengin(batchId: unknown) {
    checkId(batchId, "出力番号")
    const entry = this.store.history().find(({ id }) => id === batchId)
    if (!entry) throw new LookupError(`出力番号${batchId}の履歴が見つかりません。`)
    const saved = this.save(batchId)
    return {
      batch_id: batchId,
      client_id: entry.client_id,
      client_name: entry.client_name,
      transfer_date: entry.transfer_date,
      count: entry.count,
      total: entry.total,
      bytes: saved.bytes,
      path: saved.path,
      created: saved.created,
      demo: this.store.demo,
    }
  }

  private client(clientId: unknown): Client {
    checkId(clientId, "請求先ID")
    const client = this.store.clients().find(({ id }) => id === clientId)
    if (!client) throw new LookupError(`請求先 #${clientId} が見つかりません。`)
    return client
  }

  /** 出力する請求書を番号順に返す。省略時に、過去に出力した請求書を含めない。 */
  private static targets(client: Client, rows: Summary[], invoiceIds: unknown): Summary[] {
    if (invoiceIds === null) {
      const targets = rows.filter((row) => row.client_id === client.id && unexported(row))
      if (!targets.length) {
        throw new ValidationError(
          `「${client.name}」に、未出力の確認済みの請求書がありません。作成済みの` +
            "ファイルは出力履歴から再取得できます。再出力する場合は請求書IDを指定してください。"
        )
      }
      return targets.sort((a, b) => a.id - b.id)
    }
    if (!Array.isArray(invoiceIds) || !invoiceIds.length) {
      throw new ValidationError("対象を絞る場合は、請求書IDを1件以上の一覧で指定してください。")
    }
    const found = new Map(rows.map((row) => [row.id, row]))
    const targets: Summary[] = []
    const missing: string[] = []
    for (const number of invoiceIds) {
      checkId(number, "請求書ID")
      const row = found.get(number)
      if (row) targets.push(row)
      else missing.push(`#${number}`)
    }
    if (missing.length) throw new LookupError(`請求書 ${missing.join("、")} が見つかりません。`)
    return targets.sort((a, b) => a.id - b.id)
  }

  /** Store に渡す出力の指定と、それを検査したプレビューを返す。 */
  private prepare({ client_id, transfer_date, invoice_ids = null }: PreviewOptions) {
    const client = this.client(client_id)
    const rows = this.store.summaries()
    const targets = InvoiceTools.targets(client, rows, invoice_ids)
    const request = {
      items: targets.map(({ id, revision }) => ({ id, revision })),
      sender: client.sender,
      transfer_date,
      newline: this.settings.newline,
      client_id: client.id,
      client_revision: client.revision,
    }
    const result = this.store.batch(request)
    // 確定までに変わってはならない値をすべて含める。別のプロセスでも同じ値になる。
    const scope = [fs.realpathSync(this.store.path), client, request, result]
    const past = new Map<number, { batch_id: number; transfer_date: string }[]>()
    for (const { id, transfer_date, invoices } of this.store.history()) {
      for (const invoice of invoices) {
        const entries = past.get(invoice.id) ?? []
        past.set(invoice.id, [...entries, { batch_id: id, transfer_date }])
      }
    }
    const chosen = new Set(targets.map((row) => row.id))
    const preview = {
      preview_id: createHash("sha256").update(JSON.stringify(scope)).digest("hex").slice(0, 32),
      client_id: client.id,
      client_name: client.name,
      transfer_date: result.transfer_date,
      invoice_ids: targets.map((row) => row.id),
      count: result.count,
      total: result.total,
      bytes: result.bytes,
      reexport_count: result.reexport_count,
      invoices: targets.map((row) => ({
        id: row.id,
        issuer: row.issuer,
        invoice_number: row.invoice_number,
        due_on: row.due_on,
        status: row.status,
        amount: row.amount,
        invoice_total: row.total,
        past_exports: past.get(row.id) ?? [],
      })),
      excluded_counts: counts(
        rows.filter((row) => row.client_id === client.id && !chosen.has(row.id))
      ),
      unassigned_count: unassignedCount(rows),
      demo: this.store.demo,
    }
    return { request, preview }
  }

  /** 保存先を用意し、writeNew と同じ方法で新しいファイルを作れることを確かめる。 */
  private folder(): string {
    const probe = path.join(this.outputDir, `.${randomUUID()}.tmp`)
    const link = `${probe}.link`
    try {
      fs.mkdirSync(this.outputDir, { recursive: true, mode: 0o700 })
      try {
        fs.writeFileSync(probe, "", { flag: "wx", mode: 0o600 })
        fs.linkSync(probe, link)
      } finally {
        fs.rmSync(link, { force: true })
        fs.rmSync(probe, { force: true })
      }
      return this.outputDir
    } catch {
      throw new ValidationError(
        `保存先のフォルダを使用できません。場所と権限を確認してください。${this.outputDir}`
      )
    }
  }

  /** 作成済みのファイルを保存し、場所と、新しく保存したかどうかを返す。 */
  private save(batchId: number) {
    const [name, content] = this.store.download(batchId)
    const target = path.join(this.folder(), name)
    return { path: target, created: writeNew(target, content), bytes: content.length }
  }
}
