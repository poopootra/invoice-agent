/**
 * 台帳の表。値はSQLiteの列名のまま扱い、JSONの列だけは「_json」を除いた名前で中身を扱う。
 *
 * 表の作成には ledger.ts のDDLを使う。列や参照を変えるときは両方を直す（test/tables.test.ts が比べる）。
 */
import { ValidationError } from "@invoice/schemas"
import type { Data, Invoice, Match, Sender, Status } from "@invoice/schemas"
import { sql, type SQL } from "drizzle-orm"
import {
  blob,
  customType,
  foreignKey,
  integer,
  primaryKey,
  sqliteTable,
  text,
  type AnySQLiteColumn,
  type SQLiteTableExtraConfigValue,
} from "drizzle-orm/sqlite-core"

/** 文字コードと数値の都合で、JSONにすると別の値に変わるものを除く。 */
function storable(value: unknown): boolean {
  if (typeof value === "string") return value.isWellFormed()
  return typeof value !== "number" || Number.isFinite(value)
}

/** 以前のアプリと同じ、空白を挟まないJSON。 */
export function encode(value: unknown): string {
  return JSON.stringify(value, (key, item: unknown) => {
    if (storable(key) && storable(item)) return item
    throw new ValidationError("台帳に保存できない文字または数値が含まれています。")
  })
}

function json<T>(column: string) {
  return customType<{ data: T; driverData: string }>({
    dataType: () => "text",
    toDriver: encode,
    fromDriver: (value): T => JSON.parse(value),
  })(column)
}

const now = sql`CURRENT_TIMESTAMP`

export const ledger = sqliteTable("ledger", {
  id: integer().primaryKey(),
  demo: integer({ mode: "boolean" }).notNull(),
  source_dir: text(),
})

export const clients = sqliteTable("clients", {
  id: integer().primaryKey(),
  name: text().notNull(),
  aliases: json<string[]>("aliases_json").notNull().default([]),
  sender: json<Sender>("sender_json"),
  revision: integer().notNull().default(1),
  master_version: integer().notNull().default(0),
})

export const customers = sqliteTable(
  "customers",
  {
    client_id: integer()
      .notNull()
      .references(() => clients.id),
    customer_id: text().notNull(),
    customer_name: text().notNull(),
    bank_code: text().notNull(),
    branch_code: text().notNull(),
    account_type: text().notNull(),
    account_number: text().notNull(),
    account_holder_kana: text().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.client_id,
        table.account_number,
        table.bank_code,
        table.branch_code,
        table.account_type,
        table.customer_id,
      ],
    }),
  ]
)

/** 会社名は出力した時点の記録。後から登録名を変えても更新しない。 */
export const batches = sqliteTable("batches", {
  id: integer().primaryKey(),
  transfer_date: text().notNull(),
  count: integer().notNull(),
  total: integer().notNull(),
  content: blob({ mode: "buffer" }).notNull(),
  created_at: text().notNull().default(now),
  client_id: integer().references(() => clients.id),
  client_name: text(),
})

export const invoices = sqliteTable(
  "invoices",
  {
    id: integer().primaryKey(),
    digest: text().notNull().unique(),
    filename: text().notNull(),
    pages: integer().notNull(),
    source_path: text(),
    provider: text().notNull(),
    schema: json<Invoice["schema"]>("schema_json").notNull(),
    extracted: json<Data>("extracted_json").notNull(),
    data: json<Data>("data_json").notNull(),
    match: json<Match>("match_json").notNull(),
    amount: integer(),
    memo: text().notNull().default(""),
    status: text().$type<Status>().notNull().default("draft"),
    revision: integer().notNull().default(1),
    /** 最新の出力。batch_invoices に同じ組の記録がなければ保存できない。 */
    batch_id: integer(),
    created_at: text().notNull().default(now),
    updated_at: text().notNull().default(now),
    paid_from_exported: integer({ mode: "boolean" }).notNull().default(false),
    client_id: integer().references(() => clients.id),
  },
  (table): SQLiteTableExtraConfigValue[] => [
    foreignKey({
      columns: [table.batch_id, table.id],
      foreignColumns: [batchInvoices.batch_id, batchInvoices.invoice_id],
    }),
  ]
)

/** AIごとの抽出値。確認中のデータとは別に持つ。 */
export const readings = sqliteTable(
  "readings",
  {
    invoice_id: integer()
      .notNull()
      .references(() => invoices.id),
    provider: text().notNull(),
    data: json<Data>("data_json").notNull(),
  },
  (table) => [primaryKey({ columns: [table.invoice_id, table.provider] })]
)

/** 旧台帳の画像。一致する原本が再連携されたときに消す。 */
export const pages = sqliteTable(
  "pages",
  {
    invoice_id: integer()
      .notNull()
      .references(() => invoices.id),
    number: integer().notNull(),
    image: blob({ mode: "buffer" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.invoice_id, table.number] })]
)

/** 出力した時点の請求書。その後に請求書を直しても更新しない。 */
export const batchInvoices = sqliteTable(
  "batch_invoices",
  {
    batch_id: integer()
      .notNull()
      .references(() => batches.id),
    invoice_id: integer()
      .notNull()
      .references(() => invoices.id),
    position: integer().notNull(),
    issuer: text(),
    invoice_number: text(),
    issued_on: text(),
    filename: text().notNull(),
    amount: integer(),
  },
  (table) => [primaryKey({ columns: [table.batch_id, table.invoice_id] })]
)

/** JSONの列の1項目。索引と同じ式にするため、項目名は値として渡さずSQLに書く。 */
export function field(column: AnySQLiteColumn, name: string): SQL<string | null> {
  return sql<string | null>`json_extract(${column}, ${sql.raw(`'$.${name}'`)})`
}
