import { spawn } from "node:child_process"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { text } from "node:stream/consumers"
import { Store } from "@invoice/core/store"
import { beforeEach, expect, onTestFinished, test } from "vitest"

const WEB = resolve(import.meta.dirname, "..")
// 本物の代わりに、受け取った指定を書き出し、終了の合図を待つ。合図が届かなくても残り続けない。
const NEXT = `
const { INVOICE_AGENT_ROOT: root, INVOICE_DB: db, INVOICE_WEB_DEMO: demo } = process.env
console.log(JSON.stringify({ args: process.argv.slice(2), root, db, demo, umask: process.umask() }))
process.once("SIGTERM", () => process.exit(7))
setTimeout(() => {}, 10_000)
`

let root: string

/** 実際の設定や台帳、作成済みの画面を使わないよう、起動スクリプトだけを一時フォルダに写す。 */
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "請求書デスク ")))
  onTestFinished(() => rmSync(root, { recursive: true }))
  write("package.json", '{ "type": "module" }')
  write("node_modules/next/dist/bin/next", NEXT)
  write(".next/BUILD_ID", "test")
  symlinkSync(join(WEB, "node_modules/@invoice"), join(root, "apps/web/node_modules/@invoice"))
  cpSync(join(WEB, "scripts/serve.ts"), join(root, "apps/web/scripts/serve.ts"))
})

function write(path: string, content: string) {
  const file = join(root, "apps/web", path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

function start(...args: string[]) {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", join(root, "apps/web/scripts/serve.ts"), ...args],
    // pnpm は、利用者がいたフォルダを INIT_CWD で渡す。
    { cwd: WEB, env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: root, INIT_CWD: root } }
  )
  const exited = new Promise<number | null>((done) => child.once("exit", done))
  onTestFinished(async () => {
    child.kill("SIGTERM")
    await exited
  })
  return { child, exited }
}

/** 起動を断ったときの、終了コードと表示した文。 */
async function refused(...args: string[]) {
  const { child, exited } = start(...args)
  const [code, output, error] = await Promise.all([exited, text(child.stdout), text(child.stderr)])
  expect(output).toBe("")
  return { code, error }
}

async function started(...args: string[]) {
  const { child, exited } = start(...args)
  let output = ""
  for await (const chunk of child.stdout.setEncoding("utf8")) {
    output += chunk
    if (output.split("\n").length > 2) break
  }
  const [title = "", passed = ""] = output.split("\n")
  return { child, exited, title, next: JSON.parse(passed) as Record<string, unknown> }
}

test("空いているポートで、指定した台帳をこのPCの中だけに公開する", async () => {
  const { child, exited, title, next } = await started("--db", "台帳/通常.sqlite3", "--port", "0")
  const port = /^請求書デスク {3}http:\/\/127\.0\.0\.1:([1-9][0-9]*)\/ /.exec(title)?.[1]
  const db = join(root, "台帳/通常.sqlite3")
  expect(next).toEqual({
    args: ["start", "--hostname", "127.0.0.1", "--port", port],
    root,
    db,
    demo: "0",
    umask: 0o077,
  })
  expect(statSync(db).mode & 0o777).toBe(0o600)

  child.kill("SIGTERM")
  expect(await exited).toBe(7)
})

test("開発用の起動には、作成済みの画面がなくてもよい", async () => {
  rmSync(join(root, "apps/web/.next"), { recursive: true })
  const { next } = await started("--dev", "--demo", "--port", "0")
  expect(next).toMatchObject({ demo: "1", root })
  expect(next.args).toEqual(expect.arrayContaining(["dev", "--hostname", "127.0.0.1"]))

  const { code, error } = await refused("--demo", "--port", "0")
  expect(code).toBe(1)
  expect(error).toContain("画面が作成されていません。")
  expect(error).toContain("pnpm build")
})

test.each([
  [["--unknown"], "起動時の指定"],
  [["8765"], "起動時の指定"],
  [["--port", "65536"], "0〜65535"],
  [["--port", "http"], "0〜65535"],
  [["--db", ""], "パスを指定"],
  [["--demo", "--db", "台帳.sqlite3"], "同時に指定できません"],
])("%j では起動せず、使い方を示す", async (args, message) => {
  const { code, error } = await refused(...args)
  expect(code).toBe(2)
  expect(error).toContain(message)
  expect(error).toContain("使い方  pnpm start")
})

test("使用中のポートと開けない台帳は、起動する前に知らせる", async () => {
  const server = createServer().listen(0, "127.0.0.1")
  onTestFinished(() => void server.close())
  await new Promise((done) => server.once("listening", done))
  const { port } = server.address() as AddressInfo
  const busy = await refused("--demo", "--port", String(port))
  expect(busy).toEqual({ code: 1, error: expect.stringContaining(`ポート${port}は使用中です。`) })

  const demo = join(root, "検証用.sqlite3")
  new Store(demo, { demo: true }).close()
  const mixed = await refused("--db", demo, "--port", "0")
  expect(mixed).toEqual({ code: 1, error: expect.stringContaining("通常台帳と検証用台帳") })

  writeFileSync(join(root, "壊れた台帳.sqlite3"), "SQLiteではない内容")
  const broken = await refused("--db", "壊れた台帳.sqlite3", "--port", "0")
  expect(broken).toEqual({ code: 1, error: expect.stringContaining("データにアクセスできません") })
})
