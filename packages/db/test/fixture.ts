import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { openLedger, type Connection } from "../src/index"

function unused(): never {
  throw new Error("新しい台帳では、以前の形式からの移行を行わない。")
}

/** テストの終わりに消す、新しい検証用台帳。 */
export function newLedger(t: TestContext): Connection {
  const folder = mkdtempSync(join(tmpdir(), "invoice-db-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const rules = { companyName: unused, companyKey: unused, match: unused }
  return openLedger(join(folder, "demo.sqlite3"), { demo: true, sender: null, rules })
}
