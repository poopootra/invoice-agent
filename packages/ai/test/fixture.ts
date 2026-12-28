/** AIのテストで共有する、依頼の内容と、各社のコマンドの代わり。どこにも送信しない。 */
import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import { ValidationError } from "@invoice/schemas"

import type { Request } from "../src/job.ts"

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
export const SCHEMA = {
  type: "object",
  properties: { total: { type: "integer" } },
  required: ["total"],
  additionalProperties: false,
}
export const OUTPUT = { total: 720 }

// テストで変えた環境変数と Node.js の場所を、毎回元に戻す。
const { env, execPath } = process
afterEach(() => {
  process.env = env
  process.execPath = execPath
})

/** ページ番号だけが違う、PNGとして始まる画像。 */
export function png(page: number): Buffer {
  return Buffer.from(`\x89PNG\r\n\x1a\n${page}`, "latin1")
}

/** テストの終わりに消す、実際の場所のフォルダ。名前には空白と引用符を含む。 */
export function temporaryFolder(t: TestContext): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "invoice ai's ")))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** 2ページの画像を置いた、1件分の依頼。 */
export function requestFor(t: TestContext, provider: Request["provider"]): Request {
  const workspace = join(temporaryFolder(t), "pages")
  mkdirSync(workspace)
  const images = [1, 2].map((page) => {
    const path = join(workspace, `page-000${page}.png`)
    writeFileSync(path, png(page))
    return path
  })
  return {
    provider,
    antigravity_mode: "cli",
    model: "test-model",
    project: "",
    location: "",
    schema: SCHEMA,
    skill: "読み取りの手順",
    workspace,
    images,
  }
}

export interface Call {
  args: string[]
  cwd: string
  /** スクリプトが note で残した内容。 */
  noted?: unknown
}

/**
 * PATH にある唯一のコマンドとして script を動かし、呼ばれた内容を記録する。
 * script では args、note（内容を添えて記録する）、print（JSONを1行で出力する）を使える。
 */
export function fakeCommand(t: TestContext, name: string, script: string) {
  const folder = temporaryFolder(t)
  const log = join(folder, "calls.jsonl")
  const path = join(folder, name)
  const source = `#!${execPath}
const { appendFileSync, readFileSync } = require("node:fs")
const args = process.argv.slice(2)
const note = (noted) => {
  const call = JSON.stringify({ args, cwd: process.cwd(), noted })
  appendFileSync(${JSON.stringify(log)}, call + "\\n")
}
const print = (value) => process.stdout.write(JSON.stringify(value) + "\\n")
${script}
`
  writeFileSync(path, source, { mode: 0o700 })
  process.env = { ...process.env, PATH: folder }
  const calls = () => {
    const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []
    return lines.map((line) => JSON.parse(line) as Call)
  }
  return { path, calls }
}

/** 抽出できず、利用者に示す文が message を含むこと。 */
export function refused(message: string) {
  return (error: unknown) => {
    assert.ok(error instanceof ValidationError, String(error))
    assert.ok(error.message.includes(message), error.message)
    return true
  }
}
