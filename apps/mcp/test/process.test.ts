/** AIアプリが起動したときの、通信、終了コード、台帳と保存先の選び方を、実際のプロセスで確かめる。 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline"
import { describe, test, type TestContext } from "node:test"

import { Client, type VersionNegotiationMode } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"

import {
  AgentDesk,
  CLIENT,
  DATE,
  assertPrivate,
} from "../../../packages/core/test/agent-fixture.ts"
import {
  entry,
  environment,
  execute,
  pnpmProject,
} from "../../../packages/core/test/agent-process.ts"
import { TOOLS, type ToolName } from "../src/tools.ts"

interface Launch {
  command?: string
  args?: string[]
  cwd: string
  env: Record<string, string>
  mode?: VersionNegotiationMode
}

/** 公式クライアントから起動して接続する。標準エラーに何も出ていないことは close で確かめる。 */
async function connect(
  t: TestContext,
  { command = process.execPath, args = [], mode = "legacy", ...options }: Launch
) {
  const transport = new StdioClientTransport({ command, args, ...options, stderr: "pipe" })
  let log = ""
  transport.stderr?.on("data", (chunk) => (log += chunk))
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode } })
  await client.connect(transport)
  t.after(() => client.close())
  return {
    client,
    async ask(name: ToolName, given: Record<string, unknown> = {}) {
      const { content, structuredContent, isError } = await client.callTool({
        name,
        arguments: given,
      })
      assert.equal(isError, false, JSON.stringify(content))
      assertPrivate(structuredContent)
      const [only] = content
      assert.ok(only?.type === "text")
      return JSON.parse(only.text)
    },
    async close() {
      await client.close()
      assert.equal(log, "")
    },
  }
}

// どのテストも専用の台帳とプロセスだけを使うため、並べて動かせる。
describe("別プロセスのMCPサーバー", { concurrency: 4 }, () => {
  test("現行と以前のどちらの接続先からも、指定した保存先に出力できる", async (t) => {
    const desk = new AgentDesk(t)
    const folder = path.join(desk.folder, "銀行に渡す分")
    const modes: VersionNegotiationMode[] = ["auto", "legacy", { pin: "2026-07-28" }]
    const jobs = modes.map((mode, index) => ({ mode, ...desk.approved(`A-${index}`) }))
    await Promise.all(
      jobs.map(async ({ mode, id }) => {
        const { client, ask, close } = await connect(t, {
          args: [...entry("mcp"), "--demo", "--output-dir", folder],
          cwd: desk.folder,
          env: environment(desk),
          mode,
        })
        const { tools } = await client.listTools()
        assert.deepEqual(
          tools.map(({ name }) => name),
          Object.keys(TOOLS)
        )
        const target = { client_id: desk.client.id, transfer_date: DATE, invoice_ids: [id] }
        const { preview_id } = await ask("preview_zengin", target)
        const created = await ask("export_zengin", { ...target, preview_id, confirmed: true })
        const [name, content] = desk.store.download(created.batch_id)
        assert.equal(created.path, path.join(folder, name))
        assert.deepEqual(fs.readFileSync(created.path), content)
        assert.equal(fs.statSync(created.path).mode & 0o777, 0o600)
        await close()
      })
    )
    assert.deepEqual(
      desk.store.history().map(({ count }) => count),
      [1, 1, 1]
    )
  })

  test("標準出力には通信だけを書き、読めない行があっても続け、接続が閉じると正常に終わる", async (t) => {
    const desk = new AgentDesk(t)
    const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
    await Promise.all(
      versions.map(async (protocolVersion) => {
        const server = spawn(process.execPath, [...entry("mcp"), "--demo"], {
          cwd: desk.folder,
          env: environment(desk),
        })
        t.after(() => server.kill("SIGKILL"))
        const closed = once(server, "close")
        let log = ""
        server.stderr.setEncoding("utf8").on("data", (text: string) => (log += text))
        const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
        const send = (message: object) =>
          server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
        const ask = async (method: string, params: object = {}) => {
          send({ id: 1, method, params })
          const { value } = await lines.next()
          const { jsonrpc, id, ...answer } = JSON.parse(value)
          assert.deepEqual([jsonrpc, id], ["2.0", 1])
          return answer
        }

        const hello = { capabilities: {}, clientInfo: { name: "test", version: "1" } }
        const { result } = await ask("initialize", { ...hello, protocolVersion })
        assert.equal(result.protocolVersion, protocolVersion)
        assert.equal(result.serverInfo.name, "invoice-agent")
        send({ method: "notifications/initialized" })
        const listed = await ask("tools/list")
        assert.deepEqual(
          listed.result.tools.map(({ name }: { name: string }) => name),
          Object.keys(TOOLS)
        )
        // 形の違う通信は読み飛ばす。1行目はJSONではなく、次は要求の形になっていない。
        server.stdin.write("口座番号 0012345\n")
        send({ id: 2, method: ["0012345"] })
        const called = await ask("tools/call", { name: "list_clients", arguments: {} })
        assert.equal(JSON.parse(called.result.content[0].text).clients[0].name, CLIENT)
        assert.equal(
          (await ask("tools/call", { name: "approve", arguments: {} })).error.code,
          -32602
        )
        assert.equal((await ask("unknown/method")).error.code, -32601)

        server.stdin.end()
        assert.equal((await lines.next()).done, true)
        assert.deepEqual(await closed, [0, null])
        // 読めなかった通信の内容は、ログにも残さない。
        assert.equal(log, "通信の内容を処理できませんでした。ZodError\n")
      })
    )
  })

  test("起動できない理由は、標準エラーにJSON1行で返す", async (t) => {
    const desk = new AgentDesk(t)
    const broken = path.join(desk.folder, "broken.sqlite3")
    fs.writeFileSync(broken, "not a database".repeat(100))
    const gone = { npm_lifecycle_event: "mcp", INIT_CWD: path.join(desk.folder, "ない") }
    const cases: [string[], number, string, string, Record<string, string>?][] = [
      [["--db", desk.store.path], 1, "invalid", "別々のファイル"],
      [["--db", broken], 1, "unavailable", "データにアクセスできません"],
      [["--demo"], 1, "invalid", "AI_PROVIDER", { AI_PROVIDER: "unknown" }],
      [["--demo"], 1, "unavailable", "データにアクセスできません", gone],
      [["--demo", "--db", "x"], 2, "usage", "argument --db: not allowed with argument --demo"],
      [["--db", ""], 2, "usage", "データベースのパスを指定してください。"],
      [["--db", "x", "--db", "y"], 2, "usage", "argument --db: 指定できるのは1回だけです。"],
      [["--demo", "--output-dir", " "], 2, "usage", "保存先のフォルダを指定してください。"],
      [["--demo", "--output", "x"], 2, "usage", "unrecognized arguments: --output x"],
      [["--demo", "list_clients"], 2, "usage", "unrecognized arguments: list_clients"],
    ]
    await Promise.all(
      cases.map(async ([args, status, code, message, changes]) => {
        const options = { cwd: desk.folder, env: environment(desk, changes) }
        const result = await execute(process.execPath, [...entry("mcp"), ...args], options)
        assert.deepEqual([result.status, result.stdout], [status, ""], result.stderr)
        assert.equal(result.stderr.trimEnd().split("\n").length, 1)
        const problem = JSON.parse(result.stderr)
        assert.equal(problem.code, code)
        assert.ok(problem.error.includes(message), problem.error)
        assert.equal(
          problem.usage?.startsWith("usage: pnpm -s mcp [-h]"),
          code === "usage" || undefined
        )
      })
    )
    // 断った指定で、台帳や保存先を作らない。
    for (const name of ["x", "y", "exports"]) {
      assert.ok(!fs.existsSync(path.join(desk.folder, name)))
    }
  })

  test("相対パスの台帳と保存先は、AIアプリがいたフォルダから探す", async (t) => {
    const desk = new AgentDesk(t)
    const caller = path.join(desk.folder, "受取 請求書")
    desk.useNormalLedger("受取 請求書/台帳#1.sqlite3")
    desk.create()
    const [name, content] = desk.store.download(1)
    // pnpm は、作業フォルダをここに変えてから起動する。
    const project = pnpmProject(t)
    const options = ["--db", "台帳#1.sqlite3", "--output-dir", "./保存先"]
    const env = environment(desk)
    const launches: Launch[] = [
      { command: "pnpm", args: ["--dir", project, "-s", "mcp", ...options], cwd: caller, env },
      // 直接起動したときは、ほかの pnpm から引き継いだ値ではなく、作業フォルダを使う。
      {
        args: [...entry("mcp"), ...options],
        cwd: caller,
        env: { ...env, INIT_CWD: project, npm_lifecycle_event: "test" },
      },
    ]
    for (const launch of launches) {
      const { ask, close } = await connect(t, launch)
      assert.equal((await ask("list_invoice")).count, 1)
      const saved = await ask("download_zengin", { batch_id: 1 })
      assert.deepEqual([saved.path, saved.created], [path.join(caller, "保存先", name), true])
      assert.deepEqual(fs.readFileSync(saved.path), content)
      fs.rmSync(saved.path)
      await close()
    }
    assert.deepEqual(fs.readdirSync(project), ["package.json"])
  })

  test("設定ファイルの相対パスは、起動した場所によらず、設定ファイルのあるフォルダから探す", async (t) => {
    const desk = new AgentDesk(t)
    desk.useNormalLedger("設定の台帳/通常.sqlite3")
    desk.create()
    fs.writeFileSync(path.join(desk.folder, ".env"), "INVOICE_DB=設定の台帳/通常.sqlite3\n")
    const project = pnpmProject(t)
    const caller = path.join(desk.folder, "別の場所")
    fs.mkdirSync(caller)
    const { ask, close } = await connect(t, {
      command: "pnpm",
      args: ["--dir", project, "-s", "mcp"],
      cwd: caller,
      env: environment(desk),
    })
    const saved = await ask("download_zengin", { batch_id: 1 })
    assert.equal(path.dirname(saved.path), path.join(desk.folder, "設定の台帳/exports"))
    await close()
    assert.deepEqual([fs.readdirSync(caller), fs.readdirSync(project)], [[], ["package.json"]])
  })
})
