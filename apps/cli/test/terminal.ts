/** コマンドを、検証用の台帳と設定だけを見る状態で、同じプロセスの中で実行する。 */
import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import type { TestContext } from "node:test"

import { AgentDesk, assertPrivate } from "../../../packages/core/test/agent-fixture.ts"
import { environment } from "../../../packages/core/test/agent-process.ts"
import { main } from "../src/main.ts"

const NAMES = ["stdout", "stderr"] as const

// テストの合否も同じ標準出力に流れる。一緒に受け取ると合否が消えるため、コマンドが書いた文だけを分ける。
const running = new AsyncLocalStorage<Record<(typeof NAMES)[number], string>>()
for (const name of NAMES) {
  const stream = process[name]
  const { write } = stream
  stream.write = (text: string | Uint8Array, ...rest: unknown[]): boolean => {
    const written = running.getStore()
    if (!written) return Reflect.apply(write, stream, [text, ...rest])
    written[name] += text
    return true
  }
}

export class Terminal {
  readonly desk: AgentDesk

  constructor(t: TestContext) {
    this.desk = new AgentDesk(t)
    const before = process.env
    process.env = environment(this.desk)
    t.after(() => {
      process.env = before
    })
  }

  /** 終了コードと、書かれた文。ledger を省くと検証用台帳を使う。 */
  run = async (args: unknown[], ledger: unknown[] = ["--demo"]) => {
    const written = { stdout: "", stderr: "" }
    const status = await running.run(written, () => main([...ledger, ...args].map(String)))
    return { status, ...written }
  }

  /** 成功した結果。標準出力はJSON1行だけで、口座と依頼人の情報を含まない。 */
  ask = async (...args: unknown[]) => {
    const { status, stdout, stderr } = await this.run(args)
    assert.deepEqual([status, stderr, stdout.split("\n").length], [0, "", 2], stderr)
    const result = JSON.parse(stdout)
    assertPrivate(result)
    return result
  }

  /** 断られた理由。標準出力は空で、標準エラーはJSON1行だけ。 */
  refused = async (args: unknown[], code: string, status = 1, ledger?: unknown[]) => {
    const found = await this.run(args, ledger)
    assert.deepEqual([found.status, found.stdout], [status, ""], found.stderr)
    assert.equal(found.stderr.split("\n").length, 2, found.stderr)
    const problem = JSON.parse(found.stderr)
    assert.equal(problem.code, code, found.stderr)
    return problem
  }
}
