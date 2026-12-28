/** 台帳の状態遷移。抽出、照合、ファイル作成を明確に分離する。 */
import { basename, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  and,
  batches,
  batchInvoices,
  clients,
  customers,
  desc,
  encode,
  eq,
  field,
  getTableColumns,
  inArray,
  invoices,
  ledger,
  max,
  ne,
  openLedger,
  pages,
  readings,
  sql,
  unionAll,
} from "@invoice/db"
import type { Connection, Db, LegacyRules } from "@invoice/db"
import { renderPdf, sourceFolder, verifiedPdf } from "@invoice/pdf"
import { Conflict, halfwidthKana, LookupError, ValidationError } from "@invoice/schemas"
import type {
  Batch,
  BatchHistory,
  BatchPreview,
  Client,
  Customer,
  CustomerPreview,
  Data,
  Invoice,
  Match,
  Review,
  Sender,
  Status,
  Summary,
} from "@invoice/schemas"
import { nameKey } from "@invoice/schemas/customers"
import { statusSchema, validate } from "@invoice/schemas/server"
import { buildZengin } from "@invoice/zengin"
import {
  checkClient,
  checkOverlap,
  checkSender,
  clientIndex,
  companyKey,
  companyName,
  compact,
  type ClientIndex,
  type ClientInput,
} from "./clients"
import { STATUS_LABELS } from "./list"
import {
  applyCustomers,
  CUSTOMER_COLUMNS,
  lookup,
  NEXT_REVISION,
  reassign,
  review,
} from "./matching"

export { STATUS_LABELS }

const MAX_AMOUNT = 9_999_999_999
const MEMO_LENGTH = 2000

/** 以前の台帳の移行でも、通常の操作と同じ条件で会社を見分けて照合する。 */
const LEGACY_RULES: LegacyRules = {
  companyName,
  companyKey,
  match: (db, data) => lookup(db, data).match,
}

const CLIENT_COLUMNS = {
  id: clients.id,
  name: clients.name,
  aliases: clients.aliases,
  sender: clients.sender,
  revision: clients.revision,
}

export interface StoreOptions {
  /** 検証用台帳。通常台帳とは、ファイルも使える銀行コードも分ける。 */
  demo?: boolean
  /** 請求先を持たない以前の台帳を開いたとき、その会社の依頼人として引き継ぐ。 */
  sender?: Sender | null
}

/** 画面やAPIから届いた確認内容。型と範囲は Store が検査する。 */
export interface ReviewInput {
  data: unknown
  amount: unknown
  memo: unknown
  revision: unknown
}

export interface SaveInput extends ReviewInput {
  /** true なら支払いの条件をすべて確かめて確認済みに、false なら要確認にする。 */
  approve: unknown
}

export interface BatchInput {
  /** 出力する請求書の番号と版。全銀ファイルにはこの順で並ぶ。 */
  items: unknown
  sender: unknown
  transfer_date: unknown
  newline: string
  client_id: unknown
  client_revision: unknown
  /** 省略すると検査だけを行い、何も保存しない。 */
  commit?: boolean
  /** 出力したことのある請求書を、もう一度出力することを確認した。 */
  allow_reexport?: boolean
}

/** 記録した全銀ファイル。 */
export interface BatchReceipt extends Batch {
  bytes: number
  reexport_count: number
}

export interface InvoiceDetail extends Invoice {
  created_at: string
  updated_at: string
}

type Transfer = BatchPreview["transfers"][number]
type Stored = ReturnType<typeof readInvoice>

export class Store {
  readonly path: string
  readonly demo: boolean
  #connection: Connection | null

  constructor(path: string, { demo = false, sender = null }: StoreOptions = {}) {
    this.path = resolve(path)
    this.demo = demo
    // 未設定や不備のある依頼人は引き継がず、設定画面で登録する。
    const usable = refusal(() => checkSender(sender, demo)) === null
    this.#connection = openLedger(this.path, {
      demo,
      sender: usable ? sender : null,
      rules: LEGACY_RULES,
    })
  }

  /** 以後の操作を断る。接続は操作ごとに閉じているため、待つ必要はない。 */
  close(): void {
    this.#connection = null
  }

  get #ledger(): Connection {
    if (!this.#connection) throw new Error("台帳は閉じられています。")
    return this.#connection
  }

  clients(): Client[] {
    return this.#ledger.read((db) =>
      db.select(CLIENT_COLUMNS).from(clients).orderBy(clients.id).all()
    )
  }

  addClient(input: ClientInput): Client {
    const { name, aliases, sender } = checkClient(input, this.demo)
    return this.#ledger.write((db) => {
      checkOverlap(db, null, name, aliases)
      const { id } = db
        .insert(clients)
        .values({ name, aliases, sender })
        .returning({ id: clients.id })
        .get()
      reassign(db)
      return readClient(db, id)
    })
  }

  updateClient(id: number, input: ClientInput & { revision: unknown }): Client {
    const revision = checkRevision(input.revision)
    const { name, aliases, sender } = checkClient(input, this.demo)
    return this.#ledger.write((db) => {
      readClient(db, id, revision)
      checkOverlap(db, id, name, aliases)
      db.update(clients)
        .set({ name, aliases, sender, revision: revision + 1 })
        .where(eq(clients.id, id))
        .run()
      reassign(db)
      return readClient(db, id)
    })
  }

  /** version を省略すると置換の結果を調べるだけで、プレビューの版を渡すと反映する。 */
  importCustomers(clientId: number, content: Buffer, version?: number): CustomerPreview {
    const apply = (db: Db) =>
      applyCustomers(db, content, { demo: this.demo, client_id: clientId, version })
    return version === undefined ? this.#ledger.read(apply) : this.#ledger.write(apply)
  }

  customers(clientId: number): Customer[] {
    return this.#ledger.read((db) => {
      readClient(db, clientId)
      return db
        .select(CUSTOMER_COLUMNS)
        .from(customers)
        .where(eq(customers.client_id, clientId))
        .orderBy(customers.customer_id)
        .all()
    })
  }

  /** 保存する前の入力で、請求先、照合、確認事項を求める。 */
  previewReview(id: number, input: ReviewInput): Review {
    const { revision, amount, memo } = checkEdit(input)
    return this.#ledger.read((db) => {
      const data = checkData(input.data, readInvoice(db, id, revision).schema)
      return review(data, amount, memo, lookup(db, data))
    })
  }

  sourceDir(): string {
    const row = this.#ledger.read((db) =>
      db.select({ folder: ledger.source_dir }).from(ledger).where(eq(ledger.id, 1)).get()
    )
    return row?.folder ?? ""
  }

  setSourceDir(value: unknown): string {
    const folder = sourceFolder(value)
    this.#ledger.write((db) =>
      db.update(ledger).set({ source_dir: folder }).where(eq(ledger.id, 1)).run()
    )
    return folder
  }

  /** 取り込む前に、同じ内容のPDFが登録済みかを調べ、ハッシュごとの請求書の番号を返す。 */
  registered(digests: string[]): Record<string, number> {
    const rows = this.#ledger.read((db) =>
      db
        .select({ id: invoices.id, digest: invoices.digest })
        .from(invoices)
        .where(inArray(invoices.digest, sql`(SELECT value FROM json_each(${encode(digests)}))`))
        .all()
    )
    return Object.fromEntries(rows.map(({ id, digest }) => [digest, id]))
  }

  /** 移動済み・旧形式の原本だけを再連携。複製で有効なリンクを差し替えない。 */
  linkExisting(path: string, digest: string): number | null {
    return this.#ledger.write((db) => {
      const row = db
        .select({ id: invoices.id, source_path: invoices.source_path })
        .from(invoices)
        .where(eq(invoices.digest, digest))
        .get()
      if (!row) return null
      if (row.source_path && sourceError(row.source_path, digest) === null) return row.id
      verifiedPdf(path, digest)
      db.update(invoices)
        .set({
          source_path: path,
          filename: basename(path),
          revision: sql`${invoices.revision} + 1`,
        })
        .where(eq(invoices.id, row.id))
        .run()
      db.get(sql`PRAGMA secure_delete = ON`)
      db.delete(pages).where(eq(pages.invoice_id, row.id)).run()
      return row.id
    })
  }

  /** 請求書の番号と、新しく登録したかどうかを返す。 */
  add(
    path: string,
    digest: string,
    pageCount: number,
    data: unknown,
    schema: Invoice["schema"],
    provider: string
  ): [number, boolean] {
    const extracted = checkData(data, schema)
    const { account_holder_kana: kana } = extracted
    const editable =
      typeof kana === "string"
        ? checkData({ ...extracted, account_holder_kana: halfwidthKana(kana) }, schema)
        : extracted
    if (pageCount < 1) throw new ValidationError("原本のページがありません。")
    // AIの処理中に差し替えられた原本を登録しない。
    verifiedPdf(path, digest)
    return this.#ledger.write((db) => {
      const existing = db
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.digest, digest))
        .get()
      if (existing) return [existing.id, false]
      const { client_id, match } = lookup(db, editable)
      const { id } = db
        .insert(invoices)
        .values({
          digest,
          filename: basename(path),
          source_path: path,
          pages: pageCount,
          provider,
          schema,
          extracted,
          data: editable,
          match,
          client_id,
        })
        .returning({ id: invoices.id })
        .get()
      return [id, true]
    })
  }

  /** AIの抽出値を照合用として追加する。確認中のデータは上書きしない。 */
  recordReading(id: number, provider: string, value: unknown): void {
    this.#ledger.write((db) => {
      const data = checkData(value, readInvoice(db, id).schema)
      db.insert(readings)
        .values({ invoice_id: id, provider, data })
        .onConflictDoUpdate({ target: [readings.invoice_id, readings.provider], set: { data } })
        .run()
    })
  }

  get(id: number): InvoiceDetail {
    const { digest, ...invoice } = this.#ledger.read((db) => {
      const stored = readInvoice(db, id)
      const batch =
        stored.batch_id === null
          ? undefined
          : db
              .select({ transfer_date: batches.transfer_date })
              .from(batches)
              .where(eq(batches.id, stored.batch_id))
              .get()
      const read = db
        .select({ provider: readings.provider, data: readings.data })
        .from(readings)
        .where(eq(readings.invoice_id, id))
        .orderBy(readings.provider)
        .all()
      const index = clientIndex(db)
      return {
        ...stored,
        transfer_date: batch?.transfer_date ?? null,
        readings: Object.fromEntries(read.map(({ provider, data }) => [provider, data])),
        reading_matches: Object.fromEntries(
          read.map(({ provider, data }) => [provider, lookup(db, data, index).match])
        ),
      }
    })
    return {
      ...invoice,
      source_error: invoice.source_path ? sourceError(invoice.source_path, digest) : null,
      ...review(invoice.data, invoice.amount, invoice.memo, invoice),
    }
  }

  summaries(): Summary[] {
    return this.#ledger.read((db) =>
      db
        .select({
          id: invoices.id,
          filename: invoices.filename,
          status: invoices.status,
          revision: invoices.revision,
          pages: invoices.pages,
          amount: invoices.amount,
          batch_id: invoices.batch_id,
          provider: invoices.provider,
          client_id: invoices.client_id,
          client_name: clients.name,
          can_restore_exported: invoices.paid_from_exported,
          match_status: sql<Match["status"]>`${field(invoices.match, "status")}`,
          recipient: field(invoices.data, "recipient"),
          issuer: field(invoices.data, "issuer"),
          invoice_number: field(invoices.data, "invoice_number"),
          total: sql<number | null>`${field(invoices.data, "total")}`,
          issued_on: field(invoices.data, "issued_on"),
          due_on: field(invoices.data, "due_on"),
        })
        .from(invoices)
        .leftJoin(clients, eq(clients.id, invoices.client_id))
        .orderBy(desc(invoices.id))
        .all()
    )
  }

  /** 原本を描画したページ。旧形式の請求書を1ページだけ開くときは、台帳に残る画像を返す。 */
  async renderPages(id: number, page?: number): Promise<Buffer[]> {
    const { invoice, legacy } = this.#ledger.read((db) => {
      const stored = readInvoice(db, id)
      if (page === undefined) return { invoice: stored }
      if (!(page >= 1 && page <= stored.pages)) {
        throw new LookupError("指定のページがありません。")
      }
      const saved = db
        .select({ image: pages.image })
        .from(pages)
        .where(and(eq(pages.invoice_id, id), eq(pages.number, page)))
        .get()
      return { invoice: stored, legacy: stored.source_path ? undefined : saved?.image }
    })
    return legacy ? [legacy] : renderPdf(original(invoice), page)
  }

  async page(id: number, number: number): Promise<Buffer> {
    const [image] = await this.renderPages(id, number)
    if (!image) throw new LookupError("指定のページがありません。")
    return image
  }

  save(id: number, input: SaveInput): InvoiceDetail {
    const { revision, amount, memo } = checkEdit(input)
    const { approve } = input
    if (typeof approve !== "boolean") throw new ValidationError("確認状態を確認してください。")
    this.#ledger.write((db) => {
      const stored = readInvoice(db, id, revision)
      if (stored.status === "exported" || stored.status === "paid") {
        const label = STATUS_LABELS[stored.status]
        throw new Conflict(`${label}の請求書は変更できません。要確認に戻してください。`)
      }
      const data = checkData(input.data, stored.schema)
      const found = lookup(db, data)
      if (approve) this.#payment(db, { ...stored, ...found, data, amount, memo })
      const { client_id, match } = found
      const status = approve ? "approved" : "draft"
      db.update(invoices)
        .set({ client_id, data, match, amount, memo, status, ...NEXT_REVISION })
        .where(eq(invoices.id, id))
        .run()
    })
    return this.get(id)
  }

  /** 保存済みの内容のまま状態だけを変える。過去の出力の記録には触れない。 */
  changeStatus(id: number, input: { revision: unknown; status: unknown }): InvoiceDetail {
    const { revision } = input
    const { data: status } = statusSchema.safeParse(input.status)
    if (!isInteger(revision) || !status) {
      throw new ValidationError("変更するステータスと更新情報を確認してください。")
    }
    this.#ledger.write((db) => {
      const stored = readInvoice(db, id, revision)
      if (status === stored.status) throw new Conflict(`すでに${STATUS_LABELS[status]}です。`)
      if (status === "exported" && !stored.can_restore_exported) {
        throw new Conflict("出力済みにするには、全銀ファイルを作成してください。")
      }
      const { client_id, client_name, match } =
        status === "draft" || status === "approved" ? lookup(db, stored.data) : stored
      if (status === "approved") {
        this.#payment(db, { ...stored, client_id, client_name, match })
      }
      db.update(invoices)
        .set({
          status,
          client_id,
          match,
          paid_from_exported: stored.status === "exported" && status === "paid",
          ...NEXT_REVISION,
        })
        .where(eq(invoices.id, id))
        .run()
    })
    return this.get(id)
  }

  /** 1社分の請求書を検査して全銀ファイルを組み立て、commit なら記録して出力済みにする。 */
  batch(input: BatchInput & { commit: true }): BatchReceipt
  batch(input: BatchInput & { commit?: false }): BatchPreview
  batch(input: BatchInput): BatchPreview | BatchReceipt
  batch(input: BatchInput): BatchPreview | BatchReceipt {
    const { items, sender, newline, client_id, client_revision, commit = false } = input
    if (!Array.isArray(items) || !items.length) {
      throw new ValidationError("確認済みの請求書を選択してください。")
    }
    if (!isInteger(client_id) || !isInteger(client_revision)) {
      throw new ValidationError("出力する請求先を確認してください。")
    }
    const prepare = (db: Db) => {
      const client = readClient(db, client_id, client_revision)
      if (!client.sender) {
        throw new ValidationError(
          `「${client.name}」の依頼人が未設定です。設定で登録してください。`
        )
      }
      if (!isDeepStrictEqual(sender, client.sender)) {
        throw new ValidationError(
          "依頼人が請求先の設定と異なります。設定の内容で出力してください。"
        )
      }
      const index = clientIndex(db)
      const checked = items.map((item: unknown) => this.#transfer(db, item, client, index))
      if (new Set(checked.map(({ invoice }) => invoice.id)).size !== checked.length) {
        throw new ValidationError("同じ請求書を複数回指定できません。")
      }
      const reexported = checked.filter(({ invoice }) => invoice.batch_id !== null).length
      if (commit && reexported && !input.allow_reexport) {
        throw new Conflict(
          `出力したことのある請求書が${reexported}件あります。再出力を確認してください。`
        )
      }
      const transfers = checked.map(({ transfer }) => transfer)
      const content = buildZengin(client.sender, transfers, input.transfer_date, newline)
      const result = {
        count: transfers.length,
        total: transfers.reduce((sum, { amount }) => sum + amount, 0),
        bytes: content.length,
        // buildZengin が、実在する日付の文字列だと確かめている。
        transfer_date: String(input.transfer_date),
        reexport_count: reexported,
      }
      if (!commit) return { ...result, transfers }
      const ids = checked.map(({ invoice }) => invoice.id)
      return { ...result, id: recordBatch(db, client, ids, result, content) }
    }
    return commit ? this.#ledger.write(prepare) : this.#ledger.read(prepare)
  }

  /** 出力する1件を、現在の請求先・マスター・原本でもう一度確かめる。 */
  #transfer(db: Db, item: unknown, client: Client, index: ClientIndex) {
    if (!isItem(item)) throw new ValidationError("出力対象の情報が不足しています。")
    const invoice = readInvoice(db, item.id, item.revision)
    const label = `請求書 #${invoice.id}`
    if (invoice.status !== "approved" && invoice.status !== "exported") {
      const state = STATUS_LABELS[invoice.status]
      throw new Conflict(`${label} は${state}のため出力対象にできません。`)
    }
    if (invoice.client_id !== client.id) {
      const owner = invoice.client_name ? `「${invoice.client_name}」` : "未分類"
      throw new ValidationError(
        `${label} の請求先は${owner}です。全銀ファイルは1社ずつ作成してください。`
      )
    }
    const { client_id, client_name, match } = invoice
    if (!isDeepStrictEqual(lookup(db, invoice.data, index), { client_id, client_name, match })) {
      throw new Conflict(
        `${label} は登録情報が更新されています。要確認に戻して照合をやり直してください。`
      )
    }
    try {
      return { invoice, transfer: this.#payment(db, invoice) }
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error
      throw new ValidationError(`${label}　${error.message}`)
    }
  }

  /** 確認の完了、状態の変更、全銀出力のすべてで同じ条件を通し、振り込む内容を返す。 */
  #payment(db: Db, invoice: Stored): Transfer {
    const { amount, memo, match } = invoice
    const data = checkData(invoice.data, invoice.schema)
    original(invoice)
    const { issues } = review(data, amount, memo, invoice)
    // 確認事項がなければ、請求元、振込額、照合できた登録口座がそろっている。
    const { customer } = match
    if (issues.length || typeof data.issuer !== "string" || amount === null || !customer) {
      throw new ValidationError(issues.join(" "))
    }
    checkDuplicate(db, invoice)
    if (!this.demo && customer.bank_code === "0000") {
      throw new ValidationError("試験銀行の情報は検証用台帳だけで使用できます。")
    }
    return {
      issuer: data.issuer,
      amount,
      account_holder_kana: customer.account_holder_kana,
      bank_code: customer.bank_code,
      branch_code: customer.branch_code,
      account_number: customer.account_number,
      account_type: customer.account_type,
    }
  }

  #filename(id: number, transferDate: string): string {
    return `${this.demo ? "TEST-" : ""}zengin-${transferDate}-${id}.dat`
  }

  /** 次に作成する全銀ファイルの名前。先にほかの出力が確定すると変わる。 */
  nextFilename(transferDate: string): string {
    const row = this.#ledger.read((db) =>
      db
        .select({ last: max(batches.id) })
        .from(batches)
        .get()
    )
    return this.#filename((row?.last ?? 0) + 1, transferDate)
  }

  /** 新しい順の出力履歴。会社名と請求書は出力した時点の記録。 */
  history(): BatchHistory[] {
    return this.#ledger.read((db) => {
      const entries = new Map<number, BatchHistory>()
      const recorded = db
        .select({
          id: batches.id,
          transfer_date: batches.transfer_date,
          count: batches.count,
          total: batches.total,
          created_at: batches.created_at,
          client_id: batches.client_id,
          client_name: batches.client_name,
        })
        .from(batches)
        .orderBy(desc(batches.id))
        .all()
      for (const batch of recorded) {
        const filename = this.#filename(batch.id, batch.transfer_date)
        entries.set(batch.id, { ...batch, filename, invoices: [] })
      }
      const members = db
        .select({
          batch_id: batchInvoices.batch_id,
          id: batchInvoices.invoice_id,
          issuer: batchInvoices.issuer,
          invoice_number: batchInvoices.invoice_number,
          filename: batchInvoices.filename,
          amount: batchInvoices.amount,
        })
        .from(batchInvoices)
        .orderBy(batchInvoices.batch_id, batchInvoices.position)
        .all()
      for (const { batch_id, ...invoice } of members) entries.get(batch_id)?.invoices.push(invoice)
      return [...entries.values()]
    })
  }

  /** 作成済みの全銀ファイルの名前と、出力した時点の内容。 */
  download(id: number): [string, Buffer] {
    const row = this.#ledger.read((db) =>
      db
        .select({ transfer_date: batches.transfer_date, content: batches.content })
        .from(batches)
        .where(eq(batches.id, checkId(id)))
        .get()
    )
    if (!row) throw new LookupError("出力ファイルが見つかりません。")
    return [this.#filename(id, row.transfer_date), row.content]
  }
}

function isInteger(value: unknown): value is number {
  return Number.isSafeInteger(value)
}

function isItem(value: unknown): value is { id: number; revision: number } {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    isInteger(value.id) &&
    "revision" in value &&
    isInteger(value.revision)
  )
}

/** 正確に表せない大きさの番号は別の番号に丸められるため、検索する前に断る。 */
function checkId(id: number): number {
  if (isInteger(id)) return id
  throw new ValidationError("数値または入力データの構造を確認してください。")
}

function checkRevision(revision: unknown): number {
  if (isInteger(revision)) return revision
  throw new ValidationError("更新情報を確認してください。")
}

function checkEdit(input: ReviewInput): { revision: number; amount: number | null; memo: string } {
  const revision = checkRevision(input.revision)
  const { amount, memo } = input
  if (amount !== null && !(isInteger(amount) && amount >= 1 && amount <= MAX_AMOUNT)) {
    throw new ValidationError("振込額には1〜9,999,999,999円の整数を指定してください。")
  }
  if (typeof memo !== "string" || !memo.isWellFormed() || [...memo].length > MEMO_LENGTH) {
    throw new ValidationError("メモは2,000文字までで入力してください。")
  }
  return { revision, amount, memo }
}

function checkData(data: unknown, schema: Stored["schema"]): Data {
  validate(data, schema)
  return data
}

/** 入力の不備で断られた理由。問題がなければ null。 */
function refusal(check: () => unknown): string | null {
  try {
    check()
    return null
  } catch (error) {
    if (error instanceof ValidationError) return error.message
    throw error
  }
}

function sourceError(path: string, digest: string): string | null {
  return refusal(() => verifiedPdf(path, digest))
}

function original(invoice: Stored): Buffer {
  if (!invoice.source_path) {
    throw new ValidationError("旧形式の請求書です。同じPDFを取り込んで原本を紐付けてください。")
  }
  return verifiedPdf(invoice.source_path, invoice.digest)
}

function readClient(db: Db, id: number, revision?: number): Client {
  const client = db
    .select(CLIENT_COLUMNS)
    .from(clients)
    .where(eq(clients.id, checkId(id)))
    .get()
  if (!client) throw new LookupError("請求先が見つかりません。")
  if (revision !== undefined && client.revision !== revision) {
    throw new Conflict("請求先の設定が変更されています。再読み込み後に内容を確認してください。")
  }
  return client
}

function readInvoice(db: Db, id: number, revision?: number) {
  const row = db
    .select({ ...getTableColumns(invoices), client_name: clients.name })
    .from(invoices)
    .leftJoin(clients, eq(clients.id, invoices.client_id))
    .where(eq(invoices.id, checkId(id)))
    .get()
  if (!row) throw new LookupError("請求書が見つかりません。")
  if (revision !== undefined && row.revision !== revision) {
    throw new Conflict("他の画面で変更されています。再読み込み後に内容を確認してください。")
  }
  const { paid_from_exported: can_restore_exported, ...invoice } = row
  return { ...invoice, can_restore_exported }
}

/** 字幅、空白、法人格の略記の差だけを除いた請求元。前株と後株は区別する。 */
function issuerKey(value: unknown): string {
  return nameKey(compact(value))
}

/** 再スキャンなどで別の請求書として登録された、同じ会社の同一の支払いを検出する。 */
function checkDuplicate(db: Db, invoice: Stored): void {
  const { issuer, invoice_number: number, issued_on: issuedOn } = invoice.data
  if (!compact(issuer) || !compact(number) || !compact(issuedOn)) return

  const numbered = field(invoices.data, "invoice_number")
  const current = db
    .select({
      id: invoices.id,
      status: sql<Status | null>`${invoices.status}`.as("status"),
      client_id: invoices.client_id,
      issuer: field(invoices.data, "issuer").as("issuer"),
    })
    .from(invoices)
    .where(
      and(
        eq(sql`trim(${numbered})`, sql`trim(${number})`),
        eq(field(invoices.data, "issued_on"), sql`${issuedOn}`),
        ne(invoices.status, "draft")
      )
    )
  // 会社の記録がない旧台帳の出力は、請求書の現在の請求先で補う。
  const exported = db
    .select({
      id: batchInvoices.invoice_id,
      status: sql<Status | null>`NULL`.as("status"),
      client_id: sql<number | null>`COALESCE(${batches.client_id}, ${invoices.client_id})`,
      issuer: batchInvoices.issuer,
    })
    .from(batchInvoices)
    .innerJoin(batches, eq(batches.id, batchInvoices.batch_id))
    .innerJoin(invoices, eq(invoices.id, batchInvoices.invoice_id))
    .where(
      and(
        eq(sql`trim(${batchInvoices.invoice_number})`, sql`trim(${number})`),
        eq(batchInvoices.issued_on, sql`${issuedOn}`)
      )
    )
  // 請求元の表記は読み取りごとに変わる。照合で同じとみなす表記は、同じ請求元として比べる。
  // 会社が分からない支払いも、二重振込を防ぐため同じ会社の可能性があるものとして扱う。
  const [other] = unionAll(current, exported)
    .all()
    .filter(
      (row) =>
        row.id !== invoice.id &&
        (row.client_id === null || row.client_id === invoice.client_id) &&
        issuerKey(row.issuer) === issuerKey(issuer)
    )
    .sort(
      (a, b) =>
        Number(a.client_id === null) - Number(b.client_id === null) ||
        Number(a.status === null) - Number(b.status === null) ||
        a.id - b.id
    )
  if (!other) return
  const state = other.status ? `${STATUS_LABELS[other.status]}の` : "出力履歴のある"
  const unknown = other.client_id === null ? "、請求先は未分類" : ""
  throw new ValidationError(
    `請求元・請求番号・発行日が同じ${state}請求書（#${other.id}${unknown}）があります。`
  )
}

/** ファイルと出力時点の請求書を残してから、請求書を出力済みにする。 */
function recordBatch(
  db: Db,
  client: Client,
  ids: number[],
  { transfer_date, count, total }: Omit<Batch, "id">,
  content: Buffer
): number {
  const { id: batch_id } = db
    .insert(batches)
    .values({
      transfer_date,
      count,
      total,
      content,
      client_id: client.id,
      client_name: client.name,
    })
    .returning({ id: batches.id })
    .get()
  for (const [index, id] of ids.entries()) {
    db.insert(batchInvoices)
      .select(
        db
          .select({
            batch_id: sql<number>`${batch_id}`.as("batch_id"),
            invoice_id: invoices.id,
            position: sql<number>`${index + 1}`.as("position"),
            issuer: field(invoices.data, "issuer").as("issuer"),
            invoice_number: field(invoices.data, "invoice_number").as("invoice_number"),
            issued_on: field(invoices.data, "issued_on").as("issued_on"),
            filename: invoices.filename,
            amount: invoices.amount,
          })
          .from(invoices)
          .where(eq(invoices.id, id))
      )
      .run()
    db.update(invoices)
      .set({ status: "exported", batch_id, ...NEXT_REVISION })
      .where(eq(invoices.id, id))
      .run()
  }
  return batch_id
}
