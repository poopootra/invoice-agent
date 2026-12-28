/** 台帳の表の作成と、請求先を持たない以前の形式からの移行。 */
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs"
import { dirname } from "node:path"
import { ValidationError, type Data, type Match, type Sender } from "@invoice/schemas"
import { and, eq, isNull, sql } from "drizzle-orm"
import { Connection, transact, type Db } from "./connection"
import { clients, encode, invoices } from "./tables"

/** 以前のアプリと同じ表。どちらのアプリで作っても、もう一方でそのまま開ける。 */
export const TABLES = {
  ledger: `
    id INTEGER PRIMARY KEY CHECK(id=1), demo INTEGER NOT NULL, source_dir TEXT
  `,
  clients: `
    id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    aliases_json TEXT NOT NULL DEFAULT '[]', sender_json TEXT,
    revision INTEGER NOT NULL DEFAULT 1, master_version INTEGER NOT NULL DEFAULT 0
  `,
  customers: `
    client_id INTEGER NOT NULL REFERENCES clients(id),
    customer_id TEXT NOT NULL, customer_name TEXT NOT NULL,
    bank_code TEXT NOT NULL, branch_code TEXT NOT NULL,
    account_type TEXT NOT NULL, account_number TEXT NOT NULL,
    account_holder_kana TEXT NOT NULL,
    PRIMARY KEY(client_id,account_number,bank_code,branch_code,account_type,customer_id)
  `,
  batches: `
    id INTEGER PRIMARY KEY, transfer_date TEXT NOT NULL,
    count INTEGER NOT NULL, total INTEGER NOT NULL, content BLOB NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    client_id INTEGER REFERENCES clients(id), client_name TEXT
  `,
  // batch_id は最新の出力。複合外部キーで、出力の記録がない出力済みを保存できないようにする。
  invoices: `
    id INTEGER PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL, pages INTEGER NOT NULL, source_path TEXT,
    provider TEXT NOT NULL, schema_json TEXT NOT NULL,
    extracted_json TEXT NOT NULL, data_json TEXT NOT NULL, match_json TEXT NOT NULL,
    amount INTEGER, memo TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft'
      CHECK(status IN ('draft','approved','exported','paid')),
    revision INTEGER NOT NULL DEFAULT 1,
    batch_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paid_from_exported INTEGER NOT NULL DEFAULT 0 CHECK(paid_from_exported IN (0,1)),
    client_id INTEGER REFERENCES clients(id),
    FOREIGN KEY(batch_id,id) REFERENCES batch_invoices(batch_id,invoice_id),
    CHECK(status!='approved' OR client_id IS NOT NULL),
    CHECK(status!='exported' OR batch_id IS NOT NULL),
    CHECK(paid_from_exported=0 OR (status='paid' AND batch_id IS NOT NULL))
  `,
  readings: `
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    provider TEXT NOT NULL, data_json TEXT NOT NULL,
    PRIMARY KEY(invoice_id, provider)
  `,
  pages: `
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    number INTEGER NOT NULL, image BLOB NOT NULL,
    PRIMARY KEY(invoice_id, number)
  `,
  batch_invoices: `
    batch_id INTEGER NOT NULL REFERENCES batches(id),
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    position INTEGER NOT NULL,
    issuer TEXT, invoice_number TEXT, issued_on TEXT,
    filename TEXT NOT NULL, amount INTEGER,
    PRIMARY KEY(batch_id, invoice_id)
  `,
}

/** 同じ支払いの検出は全件が対象になるため、請求番号で引けるようにする。 */
const DUPLICATE_INDEX = "invoice_numbers"

/** 移行に使う業務の判断。会社の見分け方と照合の条件は、通常の操作と同じものを受け取る。 */
export interface LegacyRules {
  /** 宛名から敬称を除いた会社名。 */
  companyName(recipient: unknown): string
  /** 同じ会社とみなす宛名で一致する値。会社名がなければ空。 */
  companyKey(recipient: unknown): string
  /** 請求先が決まらない理由を含む、現在の照合結果。 */
  match(db: Db, data: Data): Match
}

export interface LedgerOptions {
  demo: boolean
  /** 請求先を持たない以前の台帳を移行するとき、その会社に引き継ぐ検査済みの依頼人。 */
  sender: Sender | null
  rules: LegacyRules
}

/** 台帳を開く。なければ作り、以前の形式なら1つのトランザクションで移行する。 */
export function openLedger(path: string, options: LedgerOptions): Connection {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  if (!existsSync(path)) closeSync(openSync(path, "a", 0o600))
  // 移行の済んだ台帳は読むだけで開く。ほかのプロセスの書き込みを待たず、1バイトも変えない。
  if (!transact(path, "deferred", (db) => isReady(db, options.demo))) {
    // 移行で表を入れ替える間だけ外部キーを止め、確定前にまとめて検査する。
    transact(path, "immediate", (db) => prepare(db, options), { foreignKeys: false })
  }
  return new Connection(path, options.demo)
}

function objects(db: Db): Set<string> {
  return new Set(
    db.all<{ name: string }>(sql`SELECT name FROM sqlite_master`).map(({ name }) => name)
  )
}

function columns(db: Db, table: string): string[] {
  return db
    .all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${table})`)
    .map(({ name }) => name)
}

/** 必要な表がそろっているか。通常台帳と検証用台帳の取り違えは、どの形式でもここで断る。 */
function isReady(db: Db, demo: boolean): boolean {
  const found = objects(db)
  if (!found.has("ledger")) return false
  const row = db.get<{ demo: number } | undefined>(sql`SELECT demo FROM ledger`)
  if (row && row.demo !== Number(demo))
    throw new ValidationError("通常台帳と検証用台帳は別々のファイルを指定してください。")
  return row !== undefined && [...Object.keys(TABLES), DUPLICATE_INDEX].every((n) => found.has(n))
}

/** 表を用意する。呼出元の1トランザクションで行い、失敗した台帳には何も書き込まない。 */
function prepare(db: Db, { demo, sender, rules }: LedgerOptions): void {
  // 確かめてから書き込みを待つ間に、ほかのプロセスが移行を終えていることがある。
  if (isReady(db, demo)) return
  const found = objects(db)
  const legacy = found.has("invoices") && !found.has("clients")
  if (legacy) db.run(sql`ALTER TABLE customers RENAME TO legacy_customers`)
  for (const [name, definition] of Object.entries(TABLES)) {
    db.run(sql.raw(`CREATE TABLE IF NOT EXISTS ${name} (${definition})`))
  }
  db.run(sql`INSERT OR IGNORE INTO ledger (id,demo) VALUES (1,${Number(demo)})`)
  if (legacy) {
    migrate(db, sender, rules)
    // 出力の記録を復元できなかった請求書も、ここで見つかる。
    if (db.all(sql`PRAGMA foreign_key_check`).length) {
      throw new ValidationError(
        "台帳に参照先のない記録があるため、更新を中止しました。台帳は変更していません。"
      )
    }
  }
  db.run(
    sql.raw(`
      CREATE INDEX IF NOT EXISTS ${DUPLICATE_INDEX}
      ON invoices(trim(json_extract(data_json,'$.invoice_number')))
    `)
  )
}

function migrate(db: Db, sender: Sender | null, rules: LegacyRules): void {
  if (!columns(db, "ledger").includes("source_dir")) {
    db.run(sql`ALTER TABLE ledger ADD COLUMN source_dir TEXT`)
  }
  db.run(sql`ALTER TABLE ledger DROP COLUMN master_version`)
  db.run(sql`ALTER TABLE batches ADD COLUMN client_id INTEGER REFERENCES clients(id)`)
  db.run(sql`ALTER TABLE batches ADD COLUMN client_name TEXT`)
  const client = soleClient(db, sender, rules)
  rebuildInvoices(db, client, rules)

  // 以前の台帳は最新の出力番号だけを持つ。画面から出力した順（番号の降順）で記録を復元する。
  db.run(sql`
    INSERT OR IGNORE INTO batch_invoices
    SELECT batch_id, id, ROW_NUMBER() OVER (PARTITION BY batch_id ORDER BY id DESC),
      json_extract(data_json,'$.issuer'), json_extract(data_json,'$.invoice_number'),
      json_extract(data_json,'$.issued_on'), filename, amount
    FROM invoices WHERE batch_id IS NOT NULL
  `)
  if (!client) return
  db.run(sql`
    UPDATE batches SET client_id=${client.id}, client_name=${client.name} WHERE id IN (
      SELECT batch_invoices.batch_id FROM batch_invoices
      JOIN invoices ON invoices.id=invoice_id
      GROUP BY batch_invoices.batch_id HAVING COUNT(*)=COUNT(client_id)
    )
  `)
}

interface SoleClient {
  id: number
  name: string
  /** この会社に引き継ぐ請求書。 */
  invoices: number[]
}

/**
 * 宛名が1社だけを指す台帳なら、その会社に顧客マスターと依頼人を引き継ぐ。
 *
 * 会社を特定できない顧客マスターは legacy_customers に残し、どの会社の照合にも使わない。
 */
function soleClient(db: Db, sender: Sender | null, rules: LegacyRules): SoleClient | null {
  const recipients = db.all<{ id: number; name: unknown }>(
    sql`SELECT id, json_extract(data_json,'$.recipient') AS name FROM invoices ORDER BY id`
  )
  const named = recipients.filter((row) => rules.companyKey(row.name))
  if (new Set(named.map((row) => rules.companyKey(row.name))).size !== 1) {
    if (!db.all(sql`SELECT 1 FROM legacy_customers LIMIT 1`).length) {
      db.run(sql`DROP TABLE legacy_customers`)
    }
    return null
  }

  // 最も多い表記を登録名にする。同数なら先に登録された請求書の表記を選ぶ。
  const names = named.map((row) => rules.companyName(row.name))
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  const times = (name: string) => counts.get(name) ?? 0
  const name = names.reduce((best, other) => (times(other) > times(best) ? other : best))
  const { id } = db.insert(clients).values({ name, sender }).returning({ id: clients.id }).get()
  const copied = sql.raw(
    columns(db, "customers")
      .filter((column) => column !== "client_id")
      .join(", ")
  )
  db.run(sql`
    INSERT INTO customers (client_id, ${copied}) SELECT ${id}, ${copied} FROM legacy_customers
  `)
  db.run(sql`DROP TABLE legacy_customers`)
  return { id, name, invoices: named.map((row) => row.id) }
}

/** 制約の変わる invoices を作り直す。引き継ぐ請求書は、請求先のほかを変えない。 */
function rebuildInvoices(db: Db, client: SoleClient | null, rules: LegacyRules): void {
  // 旧表の名前を先に変えると、ほかの表の参照先まで変わる。新しい表を後から改名する。
  db.run(sql.raw(`CREATE TABLE migrated_invoices (${TABLES.invoices})`))
  const old = new Set(columns(db, "invoices"))
  const kept = sql.raw(
    columns(db, "migrated_invoices")
      .filter((column) => old.has(column) && column !== "status")
      .join(", ")
  )
  db.run(sql`
    INSERT INTO migrated_invoices (${kept}, client_id, status)
    SELECT ${kept}, owner, iif(status='approved' AND owner IS NULL, 'draft', status) FROM (
      SELECT *, iif(
        id IN (SELECT value FROM json_each(${encode(client?.invoices ?? [])})),
        ${client?.id ?? null}, NULL
      ) AS owner FROM invoices
    )
  `)
  db.run(sql`DROP TABLE invoices`)
  db.run(sql`ALTER TABLE migrated_invoices RENAME TO invoices`)
  const unassigned = db
    .select({ id: invoices.id, data: invoices.data })
    .from(invoices)
    .where(and(isNull(invoices.client_id), eq(invoices.status, "draft")))
    .all()
  for (const { id, data } of unassigned) {
    db.update(invoices)
      .set({
        match: rules.match(db, data),
        revision: sql`${invoices.revision} + 1`,
        updated_at: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(invoices.id, id))
      .run()
  }
}
