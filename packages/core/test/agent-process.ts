/** CLIとMCPサーバーを、実際の設定と台帳から切り離した別プロセスで動かす。 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { TestContext } from "node:test"

import type { AgentDesk } from "./agent-fixture.ts"
import { temporaryFolder } from "./ledger-fixture.ts"

type Entry = "cli" | "mcp"

const ROOT = path.resolve(import.meta.dirname, "../../..")
// 作業フォルダに関係なく読み込めるよう、絶対パスにする。
const TSX = import.meta.resolve("tsx")

/** node に渡す引数。 */
export function entry(name: Entry): string[] {
  return ["--import", TSX, path.join(ROOT, "apps", name, "src/index.ts")]
}

/** テスト用の台帳と設定だけを指す環境変数。.env は desk.folder のものを読む。 */
export function environment(desk: AgentDesk, changes: Record<string, string> = {}) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: desk.folder,
    INVOICE_AGENT_ROOT: desk.folder,
    INVOICE_DEMO_DB: desk.store.path,
    ...changes,
  }
}

/** 終わるまで待ち、終了コード、標準出力、標準エラーを返す。 */
export function execute(
  file: string,
  args: string[],
  options: { cwd: string; env: Record<string, string> }
): Promise<{ status: unknown; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(file, args, { ...options, timeout: 60_000 }, (error, stdout, stderr) => {
      done({ status: error ? (error.code ?? error.signal) : 0, stdout, stderr })
    })
  })
}

/**
 * 実際の package.json と同じ名前と引数で起動する、別の場所のプロジェクト。
 * 相対パスの扱いを誤っても、リポジトリの中にファイルを作らずに調べられる。
 */
export function pnpmProject(t: TestContext): string {
  const folder = temporaryFolder(t)
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    scripts: Record<Entry, string>
  }
  const relocate = (script: string) =>
    script.replace("--import tsx", `--import "${TSX}"`).replace(/apps\/\S+/, `"${ROOT}/$&"`)
  fs.writeFileSync(
    path.join(folder, "package.json"),
    JSON.stringify({
      private: true,
      scripts: { cli: relocate(scripts.cli), mcp: relocate(scripts.mcp) },
    })
  )
  return folder
}
