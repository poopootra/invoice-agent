/** OpenAI Codex SDK。Codex に保存された、既存の ChatGPT ログインを使う。 */

import { writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { Codex } from "@openai/codex-sdk"

import { isObject, parseJson, ProviderError, type Request, run, TASK } from "./job.ts"

/** SDKに付属する Codex の起動ファイル。 */
const CODEX = createRequire(import.meta.resolve("@openai/codex-sdk")).resolve(
  "@openai/codex/bin/codex.js"
)

/** 利用者の設定のうち、ログイン以外の機能と、書面の内容を別の場所へ渡すものを止める。 */
const CONFIG = [
  'forced_login_method="chatgpt"',
  'model_provider="openai"',
  "features.apps=false",
  "features.hooks=false",
  "features.plugins=false",
  "features.shell_tool=false",
  "features.multi_agent=false",
  "features.multi_agent_v2=false",
  "features.code_mode=false",
  "memories.use_memories=false",
  "memories.generate_memories=false",
  // 手元のスキルの一覧と、作業フォルダや上のフォルダにある AGENTS.md を送らない。
  // 利用者の ~/.codex/AGENTS.md だけは、Codex 0.180.0 に外す設定がなく、送られる。
  "skills.include_instructions=false",
  "project_doc_max_bytes=0",
  "analytics.enabled=false",
  "notify=[]",
]

export async function readWithCodex(request: Request): Promise<unknown> {
  const { workspace, images, schema, skill, model } = request
  // ログインの種類が違うまま実行すると、Codex が既存のログインを消すため、先に確かめる。
  const login = await run(process.execPath, [CODEX, "login", "status"])
  if (!login.ok || !/^Logged in using ChatGPT\b/m.test(login.stdout + login.stderr)) {
    throw new ProviderError("Codex の既存の ChatGPT ログインを確認してください。")
  }
  const folder = dirname(workspace)
  const instructions = join(folder, "instructions.md")
  writeFileSync(instructions, skill)
  const codex = new Codex({
    codexPathOverride: withoutHistory(folder),
    configOverrides: [
      ...CONFIG,
      `model_instructions_file=${JSON.stringify(instructions)}`,
      await disabledServers(),
    ],
  })
  const thread = codex.startThread({
    ...(model && { model }),
    workingDirectory: workspace,
    skipGitRepoCheck: true,
    sandboxMode: "read-only",
    approvalPolicy: "never",
    webSearchMode: "disabled",
  })
  const { finalResponse } = await thread.run(
    [
      { type: "text", text: TASK },
      ...images.map((path) => ({ type: "local_image" as const, path })),
    ],
    { outputSchema: schema }
  )
  const output = parseJson(finalResponse)
  if (output === undefined) {
    throw new ProviderError("指定スキーマのJSON出力が返りませんでした。")
  }
  return output
}

/** 会話とページ画像を ~/.codex に残さない指定を加える。SDKの設定にはない。 */
function withoutHistory(folder: string): string {
  const path = join(folder, "codex")
  const command = [process.execPath, CODEX].map((part) => `'${part.replaceAll("'", "'\\''")}'`)
  writeFileSync(path, `#!/bin/sh\nexec ${command.join(" ")} "$@" --ephemeral\n`, { mode: 0o700 })
  return path
}

/** 登録済みのMCPサーバーをすべて止める設定。 */
async function disabledServers(): Promise<string> {
  const listed = await run(process.execPath, [
    CODEX,
    "-c",
    "features.plugins=false",
    "mcp",
    "list",
    "--json",
  ])
  const servers = parseJson(listed.stdout)
  if (!listed.ok || !Array.isArray(servers) || !servers.every(isObject)) {
    throw new ProviderError("Codex の MCP 設定を確認できませんでした。")
  }
  // 空の表を渡しても登録済みのサーバーは残る。名前の「.」が区切りにならないよう、1つの表にまとめる。
  const blocked = servers.map(({ name }) => `${JSON.stringify(name)}={enabled=false}`)
  return `mcp_servers={${blocked.join(", ")}}`
}
