/** 台帳のテストで共有する、請求先・顧客マスター・請求書の準備。 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { ValidationError, type Client, type Data, type Status } from "@invoice/schemas"
import { blankData, loadSchema } from "@invoice/schemas/server"
import { Store, type BatchInput, type InvoiceDetail } from "../src/store"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const SCHEMA = loadSchema(
  join(ROOT, ".agents/skills/invoice-structure/references/invoice.schema.json")
)
export const DEMO_CSV = readFileSync(join(ROOT, "examples/customers.demo.csv"))

/** 見本の顧客マスターの一部を、指定した文字に置き換えたCSV。 */
export function csv(...changes: [from: string, to: string][]): Buffer {
  return Buffer.from(changes.reduce((text, [from, to]) => text.replaceAll(from, to), `${DEMO_CSV}`))
}

export const TRANSFER_DATE = "2026-12-31"
export const CLIENT = "株式会社見本商事"
export const SENDER = {
  client_code: "0000000000",
  name_kana: "ﾃｽﾄ",
  bank_code: "0000",
  branch_code: "000",
  account_type: "1",
  account_number: "0000000",
}
export const REGISTERED_KANA = "ｶ)ｱｵﾊﾞｴｲｿﾞｳ"
export const AGAIN = { commit: true, allow_reexport: true } as const

/** 白紙1ページのPDF。末尾の注釈で内容だけを変える。 */
export function pdf(note: string): Buffer {
  return Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\n" +
      `trailer<</Root 1 0 R>>\n%${note}\n`
  )
}

export function digestOf(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex")
}

/** アプリとは別のSQLiteで台帳を直接読み書きする。 */
export function sqlite<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path)
  try {
    return work(db)
  } finally {
    db.close()
  }
}

export type Row = Record<string, unknown>

/** 台帳にあるすべての表の、すべての行。 */
export function rowsOf(path: string): Partial<Record<string, Row[]>> {
  return sqlite(path, (db) => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
    return Object.fromEntries(
      tables.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name} ORDER BY 1, 2`).all()])
    )
  })
}

/** テストの終わりに消す、実際の場所のフォルダ。 */
export function temporaryFolder(t: TestContext): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "invoice-ledger-")))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** 条件に合わず断られたときの種類と文。 */
export function refused(message: string | RegExp, type: typeof ValidationError = ValidationError) {
  return (error: unknown) => {
    assert.ok(error instanceof type, String(error))
    if (typeof message === "string") assert.ok(error.message.includes(message), error.message)
    else assert.match(error.message, message)
    return true
  }
}

export interface AddOptions extends Data {
  /** 同じ請求番号の別の原本を作るときに変える。 */
  scan?: string
}

/** 検証用台帳に、依頼人を設定した請求先を1社だけ登録した状態から始める。 */
export class Desk {
  readonly folder: string
  readonly schema = SCHEMA
  store: Store
  client: Client

  constructor(t: TestContext) {
    this.folder = temporaryFolder(t)
    this.store = new Store(join(this.folder, "demo.sqlite3"), { demo: true })
    this.client = this.store.addClient({ name: CLIENT, aliases: [], sender: SENDER })
  }

  /** Store を通さずに、台帳を直接書き換える。 */
  exec(statement: string): void {
    sqlite(this.store.path, (db) => db.exec(statement))
  }

  add(number: string, { scan = number, ...fields }: AddOptions = {}): InvoiceDetail {
    const data = {
      ...blankData(this.schema),
      recipient: CLIENT,
      issuer: "株式会社あおば映像",
      invoice_number: number,
      issued_on: "2026-12-01",
      subtotal: 1000,
      tax: 100,
      total: 1100,
      bank_code: "0000",
      branch_code: "001",
      account_type: "1",
      account_number: "12345",
      account_holder_kana: REGISTERED_KANA,
      ...fields,
    }
    const path = join(this.folder, `${scan}.pdf`)
    const content = pdf(scan)
    writeFileSync(path, content)
    const [id, created] = this.store.add(path, digestOf(content), 1, data, this.schema, "JSON取込")
    assert.ok(created)
    return this.store.get(id)
  }

  save(invoice: InvoiceDetail, { approve = true, ...fields }: Data = {}): InvoiceDetail {
    const { id, revision, data } = invoice
    return this.store.save(id, {
      revision,
      data: { ...data, ...fields },
      amount: 1100,
      memo: "",
      approve,
    })
  }

  move({ id, revision }: InvoiceDetail, status: Status): InvoiceDetail {
    return this.store.changeStatus(id, { revision, status })
  }

  importMaster(client = this.client, csv: Buffer = DEMO_CSV) {
    const { version } = this.store.importCustomers(client.id, csv)
    return this.store.importCustomers(client.id, csv, version)
  }

  /** client を省略すると、最初に登録した請求先で出力する。 */
  request(
    invoices: InvoiceDetail[],
    { client = this.client, ...options }: Partial<BatchInput> & { client?: Client } = {}
  ): BatchInput {
    return {
      items: invoices.map(({ id, revision }) => ({ id, revision })),
      sender: client.sender,
      transfer_date: TRANSFER_DATE,
      newline: "none",
      client_id: client.id,
      client_revision: client.revision,
      ...options,
    }
  }

  preview(invoices: InvoiceDetail[], options: Parameters<Desk["request"]>[1] = {}) {
    return this.store.batch({ ...this.request(invoices, options), commit: false })
  }

  commit(invoices: InvoiceDetail[], options: Parameters<Desk["request"]>[1] = {}) {
    return this.store.batch({ ...this.request(invoices, options), commit: true })
  }

  /** 1件だけの全銀ファイルを作成した後の請求書。 */
  export(invoice: InvoiceDetail, options: Parameters<Desk["request"]>[1] = {}): InvoiceDetail {
    this.commit([invoice], options)
    return this.store.get(invoice.id)
  }

  /** 指定した状態までの通常の手順をたどった請求書。 */
  make(status: Status, number: string = status.toUpperCase()): InvoiceDetail {
    const invoice = this.add(number)
    if (status === "draft") return invoice
    if (status === "paid") return this.move(invoice, "paid")
    const approved = this.save(invoice)
    return status === "approved" ? approved : this.export(approved)
  }
}

/** 請求先の機能を加える前のアプリが作成していた表。 */
const LEGACY = `
  CREATE TABLE ledger (
    id INTEGER PRIMARY KEY CHECK(id=1), demo INTEGER NOT NULL,
    master_version INTEGER NOT NULL DEFAULT 0, source_dir TEXT
  );
  CREATE TABLE customers (
    customer_id TEXT NOT NULL, customer_name TEXT NOT NULL,
    bank_code TEXT NOT NULL, branch_code TEXT NOT NULL,
    account_type TEXT NOT NULL, account_number TEXT NOT NULL,
    account_holder_kana TEXT NOT NULL,
    PRIMARY KEY(account_number,bank_code,branch_code,account_type,customer_id)
  );
  CREATE TABLE batches (
    id INTEGER PRIMARY KEY, transfer_date TEXT NOT NULL,
    count INTEGER NOT NULL, total INTEGER NOT NULL, content BLOB NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE invoices (
    id INTEGER PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL, pages INTEGER NOT NULL, source_path TEXT,
    provider TEXT NOT NULL, schema_json TEXT NOT NULL,
    extracted_json TEXT NOT NULL, data_json TEXT NOT NULL, match_json TEXT NOT NULL,
    amount INTEGER, memo TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft'
      CHECK(status IN ('draft', 'approved', 'exported')),
    revision INTEGER NOT NULL DEFAULT 1,
    batch_id INTEGER REFERENCES batches(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK((status = 'exported') = (batch_id IS NOT NULL))
  );
  CREATE TABLE readings (
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    provider TEXT NOT NULL, data_json TEXT NOT NULL,
    PRIMARY KEY(invoice_id, provider)
  );
  CREATE TABLE pages (
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    number INTEGER NOT NULL, image BLOB NOT NULL,
    PRIMARY KEY(invoice_id, number)
  );
`

/**
 * 現在の台帳を以前の表に書き戻し、移行する前の全行を返す。
 *
 * page を渡すと、原本のパスの代わりにページの画像を持つ、最も古い形式にする。
 */
export function downgrade(desk: Desk, page?: Buffer) {
  const path = join(desk.folder, "legacy.sqlite3")
  rmSync(path, { force: true })
  sqlite(path, (db) => {
    db.exec(page ? LEGACY.replace(/, source_(path|dir) TEXT/g, "") : LEGACY)
    db.prepare("ATTACH ? AS current").run(desk.store.path)
    db.exec("BEGIN")
    for (const table of ["batches", "invoices", "customers", "readings", "ledger"]) {
      const columns = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map(({ name }) => name)
      const values = columns.map((name) => (name === "master_version" ? 4 : name))
      db.exec(`INSERT INTO ${table} (${columns}) SELECT ${values} FROM current.${table}`)
    }
    if (page) db.prepare("INSERT INTO pages SELECT id, 1, ? FROM invoices").run(page)
    db.exec("COMMIT")
  })
  return { path, before: rowsOf(path) }
}
