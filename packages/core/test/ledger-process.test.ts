/** 画面、CLI、MCPは別々のプロセスで動く。同時に操作しても、1つずつ行ったときと同じ結果になる。 */
import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { once } from "node:events"
import { statSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { Store } from "../src/store"
import { AGAIN, CLIENT, Desk, downgrade, SENDER, temporaryFolder } from "./ledger-fixture"
import type { Job, Outcome } from "./ledger-worker"

const WORKER = fileURLToPath(new URL("ledger-worker.ts", import.meta.url))
const PROCESSES = 4
const options = { demo: true, sender: SENDER }

/** 操作ごとにプロセスを起動し、すべての準備ができてから同時に始める。 */
async function race(jobs: Job[]): Promise<Outcome[]> {
  const ready = await Promise.all(
    jobs.map(async (job) => {
      const worker = fork(WORKER, { execArgv: ["--import", "tsx"] })
      await once(worker, "message")
      return { worker, job }
    })
  )
  return Promise.all(
    ready.map(async ({ worker, job }) => {
      worker.send(job)
      const [outcome]: Outcome[] = await once(worker, "message")
      return outcome ?? {}
    })
  )
}

/** 1つだけが成功し、残りは同じ理由で断られている。 */
function assertOneWinner(outcomes: Outcome[], reason: RegExp): void {
  const refusals = outcomes.flatMap(({ error }) => (error === undefined ? [] : [error]))
  assert.equal(refusals.length, PROCESSES - 1, refusals.join("\n"))
  for (const error of refusals) assert.match(error, reason)
}

test("以前の台帳を同時に開いても、移行は1回だけになる", async (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const exported = desk.make("exported", "ONE")
  const approved = desk.make("approved", "TWO")
  const { path } = downgrade(desk)
  const job: Job = { path, options, method: "clients", args: [] }
  const client = { id: 1, name: CLIENT, aliases: [], sender: SENDER, revision: 1 }
  assert.deepEqual(
    await race(Array.from({ length: PROCESSES }, () => job)),
    Array.from({ length: PROCESSES }, () => ({ value: [client] }))
  )
  const store = new Store(path, { demo: true })
  assert.deepEqual(
    store.history().map(({ invoices }) => invoices.map(({ id }) => id)),
    [[exported.id]]
  )
  for (const invoice of [exported, approved]) assert.deepEqual(store.get(invoice.id), invoice)
})

test("新しい台帳を同時に作り、同じ会社を登録しても、1社だけになる", async (t) => {
  const path = join(temporaryFolder(t), "新規", "demo.sqlite3")
  const names = ["株式会社同時", "㈱同時", "（株）同時", "株式会社 同時 御中"]
  const outcomes = await race(
    names.map((name) => ({
      path,
      options,
      method: "addClient",
      args: [{ name, aliases: [], sender: SENDER }],
    }))
  )
  assertOneWinner(outcomes, /会社名または別名と重なっています/)
  assert.equal(new Store(path, { demo: true }).clients().length, 1)
  assert.equal(statSync(path).mode & 0o777, 0o600)
})

test("同じ支払いの原本を同時に確認しても、確認済みになるのは1件だけ", async (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const scans = Array.from({ length: PROCESSES }, (_, index) =>
    desk.add("SAME", { scan: `scan-${index}` })
  )
  const outcomes = await race(
    scans.map(({ id, data, revision }) => ({
      path: desk.store.path,
      options,
      method: "save",
      args: [id, { data, amount: 1100, memo: "", revision, approve: true }],
    }))
  )
  assertOneWinner(outcomes, /発行日が同じ確認済みの請求書/)
  const statuses = desk.store.summaries().map(({ status }) => status)
  assert.deepEqual(statuses.sort(), ["approved", "draft", "draft", "draft"])
})

test("同じ請求書を同時に出力しても、全銀ファイルは1つだけになる", async (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const approved = desk.make("approved")
  const job: Job = {
    path: desk.store.path,
    options,
    method: "batch",
    args: [{ ...desk.request([approved]), commit: true }],
  }
  assertOneWinner(
    await race(Array.from({ length: PROCESSES }, () => job)),
    /他の画面で変更されています/
  )
  assert.deepEqual(
    desk.store.history().map(({ invoices }) => invoices.map(({ id }) => id)),
    [[approved.id]]
  )
  assert.equal(desk.store.get(approved.id).status, "exported")
})

test("再出力と支払い済みへの変更を同時に行っても、どちらか1つだけになる", async (t) => {
  const desk = new Desk(t)
  desk.importMaster()
  const exported = desk.make("exported")
  const { id, revision } = exported
  const reexport: Pick<Job, "method" | "args"> = {
    method: "batch",
    args: [{ ...desk.request([exported], AGAIN), commit: true }],
  }
  const pay: Pick<Job, "method" | "args"> = {
    method: "changeStatus",
    args: [id, { revision, status: "paid" }],
  }
  const jobs = [reexport, pay, reexport, pay]
  assertOneWinner(
    await race(jobs.map((job) => ({ path: desk.store.path, options, ...job }))),
    /他の画面で変更されています/
  )
  const current = desk.store.get(id)
  assert.equal(current.revision, revision + 1)
  assert.equal(desk.store.history().length, current.status === "paid" ? 1 : 2)
})
