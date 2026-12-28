import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

import { extract, worker } from "@invoice/ai"

import type { Request } from "../src/job.ts"
import {
  type Call,
  fakeCommand,
  OUTPUT,
  png,
  refused,
  ROOT,
  SCHEMA,
  temporaryFolder,
} from "./fixture.ts"

const PAGES = [png(1), png(2)]

/** ワーカーの応答だけを差し替える。 */
function answer(t: TestContext, reply: (request: Request) => unknown) {
  return t.mock.method(worker, "run", async (_root: string, request: Request) => reply(request))
}

/** 応答しないまま、別のコマンドも動かし続ける claude。 */
function stuckClaude(t: TestContext) {
  return fakeCommand(
    t,
    "claude",
    `
    const { pid } = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"])
    note([process.ppid, process.pid, pid])
    setInterval(() => {}, 1000)
    `
  )
}

/** 条件を満たすまで待つ。 */
async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!done()) {
    assert.ok(Date.now() < deadline, "時間内に条件を満たしませんでした。")
    await sleep(20)
  }
}

function running(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** ワーカー、claude、claude が起動したコマンドが止まり、ページ画像も残っていないこと。 */
async function leavesNothing([call]: Call[]): Promise<void> {
  assert.ok(call)
  const pids = call.noted as number[]
  await until(() => !pids.some(running) && !existsSync(dirname(call.cwd)))
}

test("ページを順に置き、スキルの本文とスキーマだけを添えて渡し、終われば消す", async (t) => {
  const run = answer(t, ({ workspace, images, ...request }) => {
    assert.deepEqual(
      images.map((path) => readFileSync(path)),
      PAGES
    )
    assert.deepEqual(images.map(dirname), [workspace, workspace])
    assert.deepEqual(readdirSync(dirname(workspace)), ["pages"])
    assert.equal(statSync(workspace).mode & 0o777, 0o700)
    assert.match(request.skill, /^# [^]*マスキング/)
    assert.deepEqual(request, {
      provider: "chatgpt",
      model: "test-model",
      antigravity_mode: "cli",
      project: "",
      location: "global",
      schema: SCHEMA,
      skill: request.skill,
    })
    return { data: OUTPUT }
  })

  const options = { provider: "chatgpt", model: "test-model", root: ROOT } as const
  assert.deepEqual(await extract(PAGES, SCHEMA, options), OUTPUT)
  assert.equal(run.mock.callCount(), 1)
  const [call] = run.mock.calls
  assert.ok(call)
  assert.equal(call.arguments[0], ROOT)
  assert.equal(existsSync(dirname(call.arguments[1].workspace)), false)
})

test("PNG以外の画像、送信先や手順の不足は、AIを呼ぶ前に断る", async (t) => {
  const run = answer(t, () => ({ data: OUTPUT }))
  const options = { provider: "claude", root: ROOT } as const
  for (const pages of [[], [Buffer.from("%PDF-1.4")], [png(1), Buffer.from("%PDF-1.4")]]) {
    await assert.rejects(extract(pages, SCHEMA, options), refused("PNG画像が必要です。"))
  }
  const vertex = { provider: "antigravity", antigravity_mode: "sdk", root: ROOT } as const
  for (const project of [undefined, " "]) {
    await assert.rejects(
      extract(PAGES, SCHEMA, { ...vertex, project }),
      refused("Vertex AI を使うには GOOGLE_CLOUD_PROJECT を指定してください。")
    )
  }
  await assert.rejects(
    extract(PAGES, SCHEMA, { ...options, root: temporaryFolder(t) }),
    refused("SKILL.md を読み込めませんでした。")
  )
  assert.equal(run.mock.callCount(), 0)
})

test("抽出できなかった理由を、送信先の名前を添えて伝え、画像を消す", async (t) => {
  const cases: [reply: unknown, message: string][] = [
    [{ data: ["wrong"] }, " から指定スキーマのJSONオブジェクトを取得できませんでした。"],
    [{ data: null }, " から指定スキーマのJSONオブジェクトを取得できませんでした。"],
    [["wrong"], " から有効な抽出結果を取得できませんでした。"],
    [
      { error: "ログインを確認してください。" },
      " の抽出に失敗しました。ログインを確認してください。",
    ],
    [new Error("private@example.test"), " の抽出処理を開始できませんでした。"],
  ]
  const services = [
    ["ChatGPT（Codex）", { provider: "chatgpt" }],
    ["Claude", { provider: "claude" }],
    ["Antigravity", { provider: "antigravity" }],
    ["Vertex AI", { provider: "antigravity", antigravity_mode: "sdk", project: "test-project" }],
  ] as const
  let reply: unknown
  const run = answer(t, () => {
    if (reply instanceof Error) throw reply
    return reply
  })
  for (const [name, options] of services) {
    for (const [value, message] of cases) {
      reply = value
      await assert.rejects(
        extract(PAGES, SCHEMA, { ...options, root: ROOT }),
        (error: Error) => refused(message)(error) && error.message === name + message
      )
    }
  }
  assert.equal(run.mock.callCount(), services.length * cases.length)
  for (const { arguments: args } of run.mock.calls) {
    assert.equal(existsSync(dirname(args[1].workspace)), false)
  }
})

test("各社のログインとADCの場所は引き継ぎ、アプリの設定と別の認証情報は渡さない", async (t) => {
  const kept = {
    CLAUDE_CONFIG_DIR: "/config/claude",
    CLOUDSDK_CONFIG: "/config/gcloud",
    CODEX_HOME: "/config/codex",
    GOOGLE_APPLICATION_CREDENTIALS: "/config/adc.json",
    HOME: "/home/operator",
  }
  const dropped = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CODEX_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_VERTEX_BASE_URL",
    "INVOICE_DB",
    "INVOICE_SCHEMA",
    "INVOICE_WEB_DEMO",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "ZENGIN_ACCOUNT_NUMBER",
    "ZENGIN_CLIENT_CODE",
    "ZENGIN_NAME_KANA",
  ]
  process.env = { ...kept, ...Object.fromEntries(dropped.map((name) => [name, "private"])) }
  const { calls } = fakeCommand(t, "claude", `note(process.env); print({ loggedIn: false })`)
  await assert.rejects(
    extract(PAGES, SCHEMA, { provider: "claude", root: ROOT }),
    refused("Claude の抽出に失敗しました。Claude Code の既存の Claude ログインを確認してください。")
  )
  const [call] = calls()
  assert.equal(call?.cwd.endsWith("/pages"), true)
  const passed = call?.noted as Partial<Record<string, string>>
  for (const [name, value] of Object.entries(kept)) assert.equal(passed[name], value, name)
  assert.deepEqual(
    Object.keys(passed).filter((name) => passed[name] === "private"),
    []
  )
})

test("制限時間を過ぎたら、AIが起動したコマンドまで止め、画像を消す", async (t) => {
  const { calls } = stuckClaude(t)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const extracting = extract(PAGES, SCHEMA, { provider: "claude", root: ROOT })
  const ended = assert.rejects(extracting, refused("Claude の抽出が時間内に完了しませんでした。"))
  await until(() => calls().length > 0)
  t.mock.timers.tick(599_999)
  await sleep(50)
  assert.ok((calls()[0]?.noted as number[]).every(running))
  t.mock.timers.tick(1)
  await ended
  await leavesNothing(calls())
})

test("アプリが途中で強制終了しても、ワーカーが画像を消して止まる", async (t) => {
  const { calls } = stuckClaude(t)
  const app = fork(fileURLToPath(new URL("app.ts", import.meta.url)), { stdio: "inherit" })
  t.after(() => app.kill("SIGKILL"))
  await until(() => calls().length > 0)
  assert.ok(existsSync(calls()[0]?.cwd ?? ""))
  app.kill("SIGKILL")
  await leavesNothing(calls())
})

test("ワーカーを起動できない場合と応答がない場合も、アプリは落とさずに伝える", async (t) => {
  const options = { provider: "claude", root: ROOT } as const
  const message = "Claude の抽出処理を開始できませんでした。"
  fakeCommand(t, "claude", `process.kill(process.ppid, "SIGKILL")`)
  await assert.rejects(extract(PAGES, SCHEMA, options), { message })
  // Node.js を更新して、起動中のアプリが使っていた実行ファイルがなくなった状態。
  process.execPath = join(temporaryFolder(t), "node")
  await assert.rejects(extract(PAGES, SCHEMA, options), { message })
})
