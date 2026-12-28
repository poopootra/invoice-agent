import assert from "node:assert/strict"
import { test } from "node:test"
import { ValidationError } from "@invoice/schemas"
import { eq, getTableName, is, sql, SQL } from "drizzle-orm"
import { getTableConfig, SQLiteSyncDialect, type SQLiteColumn } from "drizzle-orm/sqlite-core"
import { batches, clients, encode, field, invoices, TABLES } from "../src/index"
import * as tables from "../src/tables"
import { newLedger } from "./fixture"

const DEFINED = [
  tables.ledger,
  clients,
  tables.customers,
  batches,
  invoices,
  tables.readings,
  tables.pages,
  tables.batchInvoices,
]

/** 台帳に作られた表の列。 */
interface ColumnInfo {
  name: string
  type: string
  notnull: number
  dflt_value: string | null
  pk: number
}

function names(columns: { name: string }[]): string {
  return columns.map(({ name }) => name).join(",")
}

/** DDLの DEFAULT に書いたときの表記。 */
function defaultOf(column: SQLiteColumn): string | null {
  if (column.default === undefined) return null
  if (is(column.default, SQL)) return new SQLiteSyncDialect().sqlToQuery(column.default).sql
  const value = column.mapToDriverValue(column.default)
  return typeof value === "string" ? `'${value}'` : String(value)
}

test("Drizzleの表は、台帳を作るDDLと同じ列、型、既定値、主キー、参照を持つ", (t) => {
  assert.deepEqual(DEFINED.map(getTableName).sort(), Object.keys(TABLES).sort())
  newLedger(t).read((db) => {
    for (const table of DEFINED) {
      const { name, columns, foreignKeys, primaryKeys } = getTableConfig(table)
      const [composite] = primaryKeys
      const keys = (composite?.columns ?? columns.filter(({ primary }) => primary)).map(
        (column) => column.name
      )
      const created = db.all<ColumnInfo>(sql`SELECT * FROM pragma_table_info(${name})`)
      assert.deepEqual(
        columns.map((column) => ({
          name: column.name,
          type: column.getSQLType().toUpperCase(),
          required: column.notNull,
          initial: defaultOf(column),
          key: keys.indexOf(column.name) + 1,
        })),
        created.map(({ name, type, notnull, dflt_value: initial, pk: key }) => ({
          name,
          type,
          required: notnull === 1 || key > 0,
          initial,
          key,
        })),
        name
      )

      const references = db.all<{ reference: string }>(sql`
        SELECT "table" || ':' || group_concat("from") || ':' || group_concat("to") AS reference
        FROM pragma_foreign_key_list(${name}) GROUP BY id
      `)
      assert.deepEqual(
        foreignKeys
          .map((key) => key.reference())
          .map(({ columns: own, foreignTable, foreignColumns }) =>
            [getTableName(foreignTable), names(own), names(foreignColumns)].join(":")
          )
          .sort(),
        references.map(({ reference }) => reference).sort(),
        name
      )
    }
  })
})

test("数値は整数、JSONは空白なし、ファイルは元のバイト列のまま保存する", (t) => {
  const content = Buffer.from(Array.from({ length: 256 }, (_, byte) => byte))
  const sender = {
    client_code: "0000000000",
    name_kana: "ﾃｽﾄ",
    bank_code: "0000",
    branch_code: "000",
    account_type: "1",
    account_number: "0000000",
  }
  newLedger(t).write((db) => {
    db.insert(clients)
      .values({ name: "見本", aliases: ["別名"], sender })
      .run()
    db.insert(batches)
      .values({ transfer_date: "2026-12-31", count: 2, total: 9_999_999_999, content })
      .run()
    assert.deepEqual(
      db.get(sql`
        SELECT count, total, typeof(count) || typeof(total) || typeof(content) AS types,
          aliases_json, sender_json FROM batches, clients
      `),
      {
        count: 2,
        total: 9_999_999_999,
        types: "integerintegerblob",
        aliases_json: '["別名"]',
        sender_json: JSON.stringify(sender),
      }
    )
    assert.deepEqual(db.select({ content: batches.content }).from(batches).get(), { content })
    assert.deepEqual(db.select({ sender: clients.sender }).from(clients).get(), { sender })
  })
})

test("JSONにすると別の値に変わるものは、台帳に保存しない", () => {
  assert.equal(
    encode({ 番号: 1, 値: ["𠮷", null, true, -0.5] }),
    '{"番号":1,"値":["𠮷",null,true,-0.5]}'
  )
  for (const value of ["\ud800", NaN, Infinity]) {
    for (const nested of [value, [value], { a: { b: value } }]) {
      assert.throws(() => encode(nested), ValidationError)
    }
  }
  assert.throws(() => encode({ "\ud800": 1 }), ValidationError)
})

test("請求番号での検索は、台帳の索引を使う", (t) => {
  newLedger(t).read((db) => {
    const query = db
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(sql`trim(${field(invoices.data, "invoice_number")})`, sql`trim(${"INV-1"})`))
    const [plan] = db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${query.getSQL()}`)
    assert.match(plan?.detail ?? "", /SEARCH invoices USING .*INDEX invoice_numbers/)
  })
})
