/** CLIとMCPを別々のプロセスで同時に使っても、1つずつ操作したときと同じ結果になることを確かめる。 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import path from "node:path"
import { text } from "node:stream/consumers"
import { describe, test } from "node:test"

import type { ToolName } from "@invoice/mcp/tools"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"

import {
  AgentDesk,
  CLIENT,
  DATE,
  OTHER,
  assertPrivate,
} from "../../../packages/core/test/agent-fixture.ts"
import {
  entry,
  environment,
  execute,
  pnpmProject,
} from "../../../packages/core/test/agent-process.ts"

const TARGET = ["--client", CLIENT, "--date", DATE]

function cli(desk: AgentDesk, args: unknown[], changes: Record<string, string> = {}) {
  const words = [...entry("cli"), "--demo", ...args.map(String)]
  const options = { cwd: desk.folder, env: environment(desk, changes) }
  return execute(process.execPath, words, options)
}

/** 成功したコマンドの結果。 */
async function ask(...given: Parameters<typeof cli>) {
  const { status, stdout, stderr } = await cli(...given)
  assert.deepEqual([status, stderr], [0, ""])
  const result = JSON.parse(stdout)
  assertPrivate(result)
  return result
}

// どのテストも専用の台帳とプロセスだけを使うため、並べて動かせる。
describe("別プロセスのCLIとMCP", { concurrency: 4 }, () => {
  test("別のプロセスで検査した内容を、画面と共通の台帳に出力する", async (t) => {
    const desk = new AgentDesk(t)
    desk.approved("A-1")
    const { preview_id } = await ask(desk, ["preview_zengin", ...TARGET])
    const request = ["export_zengin", ...TARGET, "--preview-id", preview_id, "--confirm"]
    // 会社名を表せない文字コードの環境でも、記録した後の結果を失わない。
    const created = await ask(desk, request, { LC_ALL: "C", LANG: "C" })
    const [name, content] = desk.store.download(created.batch_id)
    assert.deepEqual([created.client_name, created.path], [CLIENT, path.join(desk.exports, name)])
    assert.deepEqual(fs.readFileSync(created.path), content)
    assert.deepEqual(
      [desk.exports, created.path].map((file) => fs.statSync(file).mode & 0o777),
      [0o700, 0o600]
    )
  })

  test("同時に確定しても作成は1回だけで、同時に再取得しても同じ1つのファイルになる", async (t) => {
    const desk = new AgentDesk(t)
    desk.approved("A-1")
    const { preview_id } = await ask(desk, ["preview_zengin", ...TARGET])
    const request = ["export_zengin", ...TARGET, "--preview-id", preview_id, "--confirm"]
    const attempts = await Promise.all(Array.from({ length: 4 }, () => cli(desk, request)))
    const created = attempts.filter(({ status }) => status === 0)
    assert.equal(created.length, 1, attempts.map(({ stderr }) => stderr).join(""))
    for (const { status, stdout, stderr } of attempts) {
      if (status === 0) continue
      assert.deepEqual([status, stdout], [1, ""])
      assert.match(JSON.parse(stderr).code, /^(conflict|invalid)$/)
    }
    const [name, content] = desk.store.download(1)
    assert.equal(desk.store.history().length, 1)
    assert.deepEqual(fs.readdirSync(desk.exports), [name])

    fs.rmSync(path.join(desk.exports, name))
    const download = ["download_zengin", "--batch-id", 1]
    const saved = await Promise.all(Array.from({ length: 4 }, () => ask(desk, download)))
    assert.deepEqual(saved.map((result) => result.created).toSorted(), [false, false, false, true])
    assert.deepEqual(new Set(saved.map((result) => result.path)).size, 1)
    assert.deepEqual(fs.readdirSync(desk.exports), [name])
    assert.deepEqual(fs.readFileSync(path.join(desk.exports, name)), content)
  })

  test("MCPで検査してCLIで作成し、CLIで検査してMCPで作成できる", async (t) => {
    const desk = new AgentDesk(t)
    desk.approved("A-1")
    desk.approved("B-1", { recipient: OTHER })
    const client = new Client({ name: "test", version: "1" })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [...entry("mcp"), "--demo"],
        cwd: desk.folder,
        env: environment(desk),
      })
    )
    t.after(() => client.close())
    const call = async (name: ToolName, given: Record<string, unknown>) => {
      const { content, isError } = await client.callTool({ name, arguments: given })
      const [only] = content
      assert.ok(only?.type === "text")
      return isError ? { refused: only.text } : JSON.parse(only.text)
    }

    const [own, other] = [desk.client, desk.other].map(({ id }) => ({
      client_id: id,
      transfer_date: DATE,
    }))
    assert.ok(own && other)
    const checked = await call("preview_zengin", own)
    assert.deepEqual(await ask(desk, ["preview_zengin", ...TARGET]), checked)
    const request = ["export_zengin", ...TARGET, "--preview-id", checked.preview_id, "--confirm"]
    const first = await ask(desk, request)
    // 起動したままのサーバーからも、ほかで作成した履歴が見え、同じ内容を二重に作成しない。
    assert.equal((await call("list_exports", { client_id: own.client_id })).count, 1)
    const repeated = { ...own, preview_id: checked.preview_id, confirmed: true }
    assert.match(
      (await call("export_zengin", repeated)).refused,
      /未出力の確認済みの請求書がありません/
    )

    const preview = await ask(desk, ["preview_zengin", "--client", OTHER, "--date", DATE])
    const second = await call("export_zengin", {
      ...other,
      preview_id: preview.preview_id,
      confirmed: true,
    })
    assert.deepEqual([first.batch_id, second.batch_id], [1, 2])
    assert.equal((await ask(desk, ["download_zengin", "--batch-id", 2])).created, false)
    assert.equal(desk.store.history().length, 2)
  })

  test("作成の途中で強制終了しても、記録とファイルの一方だけから復旧できる", async (t) => {
    const desk = new AgentDesk(t)
    desk.approved("A-1")
    const { preview_id } = await ask(desk, ["preview_zengin", ...TARGET])
    const request = ["export_zengin", ...TARGET, "--preview-id", preview_id, "--confirm"]
    const words = [...entry("cli"), "--demo", ...request]
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const command = spawn(process.execPath, words, { env: environment(desk), stdio: "ignore" })
      const closed = once(command, "close")
      // 起動してから少しずつ遅らせ、検査、記録、保存のどこかで止める。
      setTimeout(() => command.kill("SIGKILL"), 300 + attempt * 100)
      await closed
      if (desk.store.history().length) break
    }
    const { exports, count } = await ask(desk, ["list_exports"])
    assert.ok(count <= 1)
    const { batch_id } = count ? exports[0] : await ask(desk, request)
    const saved = await ask(desk, ["download_zengin", "--batch-id", batch_id])
    assert.deepEqual(fs.readFileSync(saved.path), desk.store.download(batch_id)[1])
    assert.equal(desk.store.history().length, 1)
  })

  test("AIのコマンドが見つからなければ、何も保存せず、理由を伝えて終わる", async (t) => {
    const desk = new AgentDesk(t)
    const pdf = path.resolve(import.meta.dirname, "../../../tests/fixtures/demo.pdf")
    // PDFを描画するコマンドだけが見える場所で動かし、AIのコマンドを起動も接続もさせない。
    const alone = { AI_PROVIDER: "claude", PATH: path.join(desk.folder, "描画だけ") }
    fs.mkdirSync(alone.PATH)
    for (const name of ["pdfinfo", "pdftoppm"]) {
      const folders = (process.env.PATH ?? "").split(path.delimiter)
      const found = folders.map((folder) => path.join(folder, name)).find(fs.existsSync)
      assert.ok(found, `${name} が必要です。`)
      fs.symlinkSync(found, path.join(alone.PATH, name))
    }
    assert.deepEqual(await cli(desk, ["import", pdf, "--ai"], alone), {
      status: 1,
      stdout: "Claude で抽出します（入力 1 件）。\n",
      stderr:
        "demo.pdf  失敗  Claude の抽出に失敗しました。" +
        "Claude Code CLI をインストールし、既存のログインを確認してください。\n",
    })
    assert.deepEqual(desk.store.summaries(), [])

    await cli(desk, ["import", pdf, "--manual"])
    const compare = ["compare", "--ids", 1, "--providers", "claude", "antigravity"]
    const { status, stdout, stderr } = await cli(desk, compare, alone)
    assert.equal(stdout, "#1  Claude  追加読取中\n#1  Antigravity / CLI  追加読取中\n")
    assert.match(stderr, /^#1 {2}失敗 {2}Claude の.*\n#1 {2}失敗 {2}Antigravity の.*\n$/)
    assert.equal(status, 1)
    assert.deepEqual(desk.store.get(1).readings, {})
  })

  test("設定の誤りは、AI向けのコマンドではJSON、ほかでは文で知らせる", async (t) => {
    const desk = new AgentDesk(t)
    fs.writeFileSync(path.join(desk.folder, ".env"), "AI_PROVIDER=unknown\n")
    const [clients, server, list] = await Promise.all([
      cli(desk, ["list_clients"]),
      cli(desk, ["mcp"]),
      cli(desk, ["list"]),
    ])
    for (const { status, stdout, stderr } of [clients, server]) {
      assert.deepEqual([status, stdout], [1, ""])
      const problem = JSON.parse(stderr)
      assert.equal(problem.code, "invalid")
      assert.match(problem.error, /AI_PROVIDER/)
    }
    assert.deepEqual([list.status, list.stdout], [1, ""])
    assert.match(list.stderr, /^エラー　AI_PROVIDER は .*\n$/)
  })

  test("呼び出し元のフォルダや出力先を使えなくても、内部の例外を表示しない", async (t) => {
    const desk = new AgentDesk(t)
    const gone = { npm_lifecycle_event: "cli", INIT_CWD: path.join(desk.folder, "ない") }
    const { status, stdout, stderr } = await cli(desk, ["list_clients"], gone)
    assert.deepEqual([status, stdout, JSON.parse(stderr).code], [1, "", "unavailable"])

    // `| head` のように、読む側が先に閉じる。
    const words = [...entry("cli"), "--demo", "list_clients"]
    const command = spawn(process.execPath, words, { env: environment(desk) })
    command.stdout.destroy()
    const [log, [code]] = await Promise.all([text(command.stderr), once(command, "close")])
    assert.deepEqual([log, code], ["", 1])
  })

  test("相対パスの台帳、原本、保存先は、利用者がいたフォルダから探す", async (t) => {
    const desk = new AgentDesk(t)
    const caller = path.join(desk.folder, "受取 請求書")
    desk.useNormalLedger("受取 請求書/台帳#1.sqlite3")
    desk.create()
    const [name] = desk.store.download(1)
    const project = pnpmProject(t)
    const env = environment(desk)
    const inherited = { ...env, INIT_CWD: project, npm_lifecycle_event: "test" }
    const run = async (args: string[], direct = false) => {
      const words = ["--db", "台帳#1.sqlite3", ...args]
      const { status, stdout, stderr } = await (direct
        ? execute(process.execPath, [...entry("cli"), ...words], { cwd: caller, env: inherited })
        : execute("pnpm", ["--dir", project, "-s", "cli", ...words], { cwd: caller, env }))
      assert.deepEqual([status, stderr], [0, ""])
      return stdout
    }
    const download = ["download_zengin", "--batch-id", "1", "--output-dir", "./保存先"]
    const [listed, saved] = await Promise.all([run(["list"]), run(download)])
    assert.match(listed, /^#1 {2}出力済み .* REAL\.pdf\n$/)
    assert.equal(JSON.parse(saved).path, path.join(caller, "保存先", name))
    // 直接起動したときは、ほかの pnpm から引き継いだ値ではなく、作業フォルダを使う。
    assert.equal(JSON.parse(await run(download, true)).created, false)
    assert.deepEqual(fs.readdirSync(project), ["package.json"])
  })

  test("画面の起動は、台帳とポートの指定をそのまま渡し、終了コードを受け取る", async (t) => {
    const desk = new AgentDesk(t)
    const { status, stdout, stderr } = await cli(desk, ["serve", "--port", 65536])
    assert.deepEqual([status, stdout], [2, ""])
    assert.match(stderr, /ポートは0〜65535で指定してください。/)
  })
})
