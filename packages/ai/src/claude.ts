/** Claude Agent SDK。PATH にある Claude Code の、既存の claude.ai ログインを使う。 */

import { readFileSync } from "node:fs"

import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"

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

export async function readWithClaude(request: Request): Promise<unknown> {
  const { workspace, images, schema, skill, model } = request
  const cli = findCommand("claude")
  if (!cli) {
    throw new ProviderError("Claude Code CLI をインストールし、既存のログインを確認してください。")
  }
  const { ok, stdout } = await run(cli, ["auth", "status", "--json"])
  const status = parseJson(stdout)
  if (!ok || !isObject(status) || !status.loggedIn || status.authMethod !== "claude.ai") {
    throw new ProviderError("Claude Code の既存の Claude ログインを確認してください。")
  }

  async function* messages(): AsyncGenerator<SDKUserMessage> {
    yield {
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "text", text: TASK },
          ...images.map((image) => ({
            type: "image" as const,
            source: {
              type: "base64" as const,
              media_type: "image/png" as const,
              data: readFileSync(image).toString("base64"),
            },
          })),
        ],
      },
      parent_tool_use_id: null,
    }
  }

  // 利用者の設定、フック、MCP、ツールを読み込まず、会話も保存しない。
  const session = query({
    prompt: messages(),
    options: {
      cwd: workspace,
      pathToClaudeCodeExecutable: cli,
      tools: [],
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: [],
      settings: { disableAllHooks: true },
      settingsDelivery: "argv",
      permissionMode: "dontAsk",
      outputFormat: { type: "json_schema", schema: { ...schema } },
      systemPrompt: skill,
      ...(model && { model }),
      maxTurns: 4,
      persistSession: false,
      extraArgs: { "no-chrome": null, restricted: null },
    },
  })
  for await (const message of session) {
    if (message.type !== "result") continue
    if (message.subtype !== "success") throw inferenceError(message.errors.join(" "))
    if (message.is_error) throw inferenceError(message.result, message.api_error_status)
    return message.structured_output
  }
  throw new ProviderError("Claude Agent SDK の処理結果を受け取れませんでした。")
}
