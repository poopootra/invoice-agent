import { ValidationError } from "@invoice/schemas"
import Database, { type RunResult } from "better-sqlite3"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { ledger } from "./tables"

/** トランザクションの中で使う、同期のクエリ。 */
export type Db = BaseSQLiteDatabase<"sync", RunResult>

/** ほかのプロセスの書き込みが終わるのを待つ上限（ミリ秒）。 */
const LOCK_TIMEOUT = 10_000

/** 台帳を開き、1つのトランザクションで処理して閉じる。例外なら何も残さない。 */
export function transact<T>(
  path: string,
  behavior: "deferred" | "immediate",
  work: (db: Db) => T,
  { foreignKeys = true } = {}
): T {
  // 消えた台帳を空のファイルとして作り直さない。
  const client = new Database(path, { timeout: LOCK_TIMEOUT, fileMustExist: true })
  try {
    client.pragma(`foreign_keys = ${foreignKeys ? "ON" : "OFF"}`)
    return drizzle({ client }).transaction(work, { behavior })
  } finally {
    client.close()
  }
}

/**
 * 表の用意が済んだ台帳。画面、CLI、MCPは、別々のプロセスから同じファイルを使う。
 *
 * 操作ごとに開き直すため、ファイルが控えから戻されたときも、置き換わる前の台帳に書き続けない。
 * 通常台帳と検証用台帳が入れ替わったときは、どの操作も断る。
 */
export class Connection {
  constructor(
    readonly path: string,
    readonly demo: boolean
  ) {}

  /** 途中でほかの書き込みが確定しても、最初から最後まで同じ時点の内容を読む。 */
  read<T>(work: (db: Db) => T): T {
    return transact(this.path, "deferred", (db) => work(this.#checked(db)))
  }

  /** 先に書き込みの権利を取り、読んで確かめた内容のまま確定する。 */
  write<T>(work: (db: Db) => T): T {
    return transact(this.path, "immediate", (db) => work(this.#checked(db)))
  }

  #checked(db: Db): Db {
    const row = db.select({ demo: ledger.demo }).from(ledger).where(eq(ledger.id, 1)).get()
    if (row?.demo === this.demo) return db
    throw new ValidationError(
      "台帳のファイルが、通常台帳と検証用台帳で入れ替わっています。" +
        "アプリを終了し、正しい台帳で起動し直してください。"
    )
  }
}
