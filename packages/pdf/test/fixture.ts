import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestContext } from "node:test"

import { ValidationError } from "@invoice/schemas"

/** テストの終わりに消す、実際の場所のフォルダ。 */
export function temporaryFolder(t: TestContext): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "invoice-pdf-")))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** 条件に合わず断られ、その文が示されること。 */
export function refuses(work: () => unknown, message: string): void {
  assert.throws(work, refused(message))
}

/** 描画のように、後から断られるときは assert.rejects に渡す。 */
export function refused(message: string) {
  return (error: unknown) => {
    assert.ok(error instanceof ValidationError, String(error))
    assert.ok(error.message.includes(message), error.message)
    return true
  }
}
