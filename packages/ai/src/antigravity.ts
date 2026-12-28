/** Antigravity CLI（agy）。既存のログインを使い、置いた画像の閲覧だけを許可する。 */

import { writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import {
  findCommand,
  inferenceError,
  isObject,
  parseJson,
  ProviderError,
  type Request,
  run,
  TASK,
} from "./job.ts"

export async function readWithAntigravity(request: Request): Promise<unknown> {
  const { workspace, images, schema, skill, model } = request
  const cli = findCommand("agy")
  if (!cli) throw new ProviderError("Antigravity CLI（agy）をインストールしてください。")
  const settings = {
    agentMode: "",
    // strict は許可したパスでも確認を求め、画面のない実行では答えられない。
    toolPermission: "request-review",
    allowNonWorkspaceAccess: false,
    permissions: {
      allow: images.map((image) => `read_file(${image})`),
      deny: ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"],
    },
  }
  const folder = dirname(workspace)
  const schemaFile = join(folder, "schema.json")
  writeFileSync(schemaFile, JSON.stringify(schema))
  // 画面のない実行では文字の指示しか渡せないため、画像はツールで開かせる。
  const prompt =
    `${skill}\n\n${TASK}\n` +
    "次の画像を画像閲覧ツールで順に開いてください。テキスト抽出や外部参照は禁止です。\n" +
    images.map((image, index) => `${index + 1}ページ: ${image}`).join("\n")
  const { ok, stdout, stderr } = await run(
    cli,
    [
      "--sandbox",
      "--disable-slash-commands",
      "--settings",
      JSON.stringify(settings),
      "--log-file",
      join(folder, "agy.log"),
      "--output-format",
      "json",
      "--json-schema",
      schemaFile,
      "--print-timeout",
      "590s",
      ...(model ? [`--model=${model}`] : []),
      "-p",
      prompt,
    ],
    595_000
  )
  const parsed = parseJson(stdout)
  const envelope = isObject(parsed) ? parsed : {}
  if (!ok || envelope.status !== "SUCCESS") {
    throw inferenceError(`${envelope.error ?? ""}\n${stderr}`)
  }
  const { denied_actions: denied } = envelope
  if (
    Array.isArray(denied) &&
    denied.some((item) => isObject(item) && item.action === "read_file")
  ) {
    throw new ProviderError("画像の読み取りがCLIの権限設定で拒否されました。")
  }
  return envelope.structured_output
}
