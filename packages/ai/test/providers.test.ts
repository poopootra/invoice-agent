import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { dirname, join } from "node:path"
import { json, text } from "node:stream/consumers"
import { test, type TestContext } from "node:test"

import { extract } from "@invoice/ai"

import { readWithCodex } from "../src/chatgpt.ts"
import { inferenceError, type Request, run, TASK } from "../src/job.ts"
import { readWithVertex } from "../src/vertex.ts"
import {
  type Call,
  fakeCommand,
  OUTPUT,
  png,
  refused,
  requestFor,
  ROOT,
  SCHEMA,
  temporaryFolder,
} from "./fixture.ts"

const PAGES = [png(1), png(2)]

/** 名前の直後か「=」の後にある、オプションの値。 */
function option({ args }: Call, name: string): string | undefined {
  const joined = args.find((arg) => arg.startsWith(`${name}=`))
  return joined ? joined.slice(name.length + 1) : args[args.indexOf(name) + 1]
}

// --- Claude

const CLAUDE_LOGIN = { loggedIn: true, authMethod: "claude.ai" }

/** ログインの確認に login を、抽出に result を返す Claude Code。 */
function fakeClaude(t: TestContext, login: unknown, result: object = {}, code = 0) {
  return fakeCommand(
    t,
    "claude",
    `
    if (args[0] === "auth") {
      note()
      print(${JSON.stringify(login)})
      process.exitCode = ${code}
    } else {
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const message = JSON.parse(line)
        note(message)
        if (message.type === "control_request") {
          const response = { subtype: "success", request_id: message.request_id, response: {} }
          print({ type: "control_response", response })
        } else print({ type: "result", ...${JSON.stringify(result)} })
      })
    }
    `
  )
}

test("Claude には全ページを順に渡し、ツール、利用者の設定、会話の保存を使わない", async (t) => {
  const { calls } = fakeClaude(t, CLAUDE_LOGIN, { subtype: "success", structured_output: OUTPUT })
  const options = { provider: "claude", model: "test-model", root: ROOT } as const
  assert.deepEqual(await extract(PAGES, SCHEMA, options), OUTPUT)

  const [login, start, message] = calls()
  assert.ok(login && start && message)
  assert.deepEqual(login.args, ["auth", "status", "--json"])
  assert.equal(option(start, "--tools"), "")
  assert.equal(option(start, "--setting-sources"), "")
  assert.equal(option(start, "--permission-mode"), "dontAsk")
  assert.equal(option(start, "--model"), "test-model")
  assert.equal(option(start, "--max-turns"), "4")
  assert.deepEqual(JSON.parse(option(start, "--settings") ?? ""), { disableAllHooks: true })
  assert.deepEqual(JSON.parse(option(start, "--json-schema") ?? ""), SCHEMA)
  for (const name of [
    "--strict-mcp-config",
    "--no-session-persistence",
    "--no-chrome",
    "--restricted",
  ]) {
    assert.ok(start.args.includes(name), name)
  }
  assert.ok(!start.args.includes("--mcp-config"))
  const { request } = start.noted as { request: { systemPrompt: string[] } }
  assert.match(request.systemPrompt.join(""), /^# [^]*マスキング/)
  assert.deepEqual((message.noted as { message: unknown }).message, {
    role: "user",
    content: [
      { type: "text", text: TASK },
      ...PAGES.map((page) => ({
        type: "image",
        source: { type: "base64", media_type: "image/png", data: page.toString("base64") },
      })),
    ],
  })
})

test("Claude の既存の claude.ai ログインがなければ、何も送らない", async (t) => {
  const options = { provider: "claude", root: ROOT } as const
  for (const [login, code] of [
    [{ loggedIn: false, authMethod: "claude.ai" }, 0],
    [{ loggedIn: true, authMethod: "api_key" }, 0],
    [CLAUDE_LOGIN, 1],
    [null, 0],
  ] as const) {
    const { calls } = fakeClaude(t, login, {}, code)
    await assert.rejects(
      extract(PAGES, SCHEMA, options),
      refused("Claude Code の既存の Claude ログインを確認してください。")
    )
    assert.equal(calls().length, 1)
  }
  const { path } = fakeCommand(t, "other", "")
  mkdirSync(join(dirname(path), "claude"))
  await assert.rejects(
    extract(PAGES, SCHEMA, options),
    refused("Claude Code CLI をインストールし、既存のログインを確認してください。")
  )
})

test("Claude の失敗は、診断の文を含めずに伝える", async (t) => {
  const detail = "private@example.test の請求書"
  const cases = [
    [{ subtype: "error_max_turns", errors: [`rate limit: ${detail}`] }, "利用上限"],
    [{ subtype: "success", is_error: true, result: detail, api_error_status: 401 }, "ログイン状態"],
    [{ subtype: "success", is_error: true, result: detail, api_error_status: 429 }, "利用上限"],
    [{ subtype: "success" }, "JSONオブジェクトを取得できませんでした。"],
  ] as const
  for (const [result, message] of cases) {
    fakeClaude(t, CLAUDE_LOGIN, result)
    await assert.rejects(
      extract(PAGES, SCHEMA, { provider: "claude", root: ROOT }),
      (error: Error) => refused(message)(error) && !error.message.includes("private")
    )
  }
  // SDKが結果を返さずに失敗した場合。
  const script = `
    if (args[0] === "auth") print(${JSON.stringify(CLAUDE_LOGIN)})
    else {
      process.stderr.write(${JSON.stringify(detail)})
      process.exitCode = 1
    }
  `
  fakeCommand(t, "claude", script)
  await assert.rejects(extract(PAGES, SCHEMA, { provider: "claude", root: ROOT }), {
    message: "Claude の抽出に失敗しました。接続状態、モデル設定、JSON Schema を確認してください。",
  })
})

// --- ChatGPT（Codex）

const CHATGPT_LOGIN = "Logged in using ChatGPT"
const SERVERS = [{ name: "workspace-notes" }, { name: "test.example" }]

interface CodexReplies {
  /** login status の出力と終了コード。 */
  login?: readonly [output: string, code: number]
  /** mcp list の出力と終了コード。 */
  servers?: readonly [output: unknown, code: number]
  events?: object[]
}

/** SDKに付属する Codex を起動する Node.js の代わり。 */
function fakeCodex(t: TestContext, replies: CodexReplies = {}) {
  const { login = [CHATGPT_LOGIN, 0], servers = [SERVERS, 0], events = [] } = replies
  const { path, calls } = fakeCommand(
    t,
    "node",
    `
    if (args[1] === "login") {
      note()
      process.stderr.write(${JSON.stringify(`${login[0]}\n`)})
      process.exitCode = ${login[1]}
    } else if (args.includes("mcp")) {
      note()
      print(${JSON.stringify(servers[0])})
      process.exitCode = ${servers[1]}
    } else {
      const read = (name) => readFileSync(args[args.indexOf(name) + 1], "utf8")
      const instructions = args.find((arg) => arg.startsWith("model_instructions_file="))
      note({
        input: readFileSync(0, "utf8"),
        schema: JSON.parse(read("--output-schema")),
        instructions: readFileSync(JSON.parse(instructions.split("=")[1]), "utf8"),
      })
      for (const event of ${JSON.stringify(events)}) print(event)
    }
    `
  )
  process.execPath = path
  return calls
}

/** Codex が最後の発言として text を返したときのイベント。 */
function codexAnswer(text: string): object[] {
  const usage = { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 }
  return [
    { type: "thread.started", thread_id: "test" },
    { type: "item.completed", item: { id: "1", type: "agent_message", text } },
    { type: "turn.completed", usage },
  ]
}

test("Codex には全ページを順に渡し、読み取り専用で動かして会話を残さない", async (t) => {
  const calls = fakeCodex(t, { events: codexAnswer(JSON.stringify(OUTPUT)) })
  const request = requestFor(t, "chatgpt")
  assert.deepEqual(await readWithCodex(request), OUTPUT)

  const [login, servers, start] = calls()
  assert.ok(login && servers && start)
  assert.match(login.args[0] ?? "", /\/@openai\/codex\/bin\/codex\.js$/)
  assert.deepEqual(login.args.slice(1), ["login", "status"])
  assert.deepEqual(servers.args.slice(-3), ["mcp", "list", "--json"])
  assert.deepEqual(start.noted, {
    input: TASK,
    schema: SCHEMA,
    instructions: request.skill,
  })
  assert.equal(start.args[0], login.args[0])
  assert.equal(start.args[1], "exec")
  assert.ok(start.args.includes("--ephemeral"))
  assert.ok(start.args.includes("--skip-git-repo-check"))
  assert.equal(option(start, "--sandbox"), "read-only")
  assert.equal(option(start, "--model"), "test-model")
  assert.equal(option(start, "--cd"), request.workspace)
  assert.deepEqual(
    start.args.filter((_, index) => start.args[index - 1] === "--image"),
    request.images
  )
  const config = start.args.filter((_, index) => start.args[index - 1] === "--config")
  for (const setting of [
    'forced_login_method="chatgpt"',
    'model_provider="openai"',
    ...["apps", "hooks", "plugins", "shell_tool", "multi_agent", "multi_agent_v2", "code_mode"].map(
      (name) => `features.${name}=false`
    ),
    "memories.use_memories=false",
    "memories.generate_memories=false",
    "skills.include_instructions=false",
    "project_doc_max_bytes=0",
    "analytics.enabled=false",
    "notify=[]",
    'approval_policy="never"',
    'web_search="disabled"',
    'mcp_servers={"workspace-notes"={enabled=false}, "test.example"={enabled=false}}',
  ]) {
    assert.ok(config.includes(setting), `${setting}\n${config.join("\n")}`)
  }
})

test("ChatGPT でログインしていない Codex では、何も送らない", async (t) => {
  for (const login of [
    ["Not logged in", 1],
    ["Logged in using an API key - test", 0],
    [CHATGPT_LOGIN, 1],
  ] as const) {
    const calls = fakeCodex(t, { login })
    await assert.rejects(readWithCodex(requestFor(t, "chatgpt")), {
      message: "Codex の既存の ChatGPT ログインを確認してください。",
    })
    assert.equal(calls().length, 1)
  }
})

test("登録済みのMCPサーバーを確認できなければ、Codex に送らない", async (t) => {
  for (const servers of [
    [{}, 0],
    [["broken"], 0],
    [SERVERS, 1],
  ] as const) {
    const calls = fakeCodex(t, { servers })
    await assert.rejects(readWithCodex(requestFor(t, "chatgpt")), {
      message: "Codex の MCP 設定を確認できませんでした。",
    })
    assert.equal(calls().length, 2)
  }
})

test("Codex の応答がJSONでなければ断る", async (t) => {
  fakeCodex(t, { events: codexAnswer("読み取れませんでした。") })
  await assert.rejects(readWithCodex(requestFor(t, "chatgpt")), {
    message: "指定スキーマのJSON出力が返りませんでした。",
  })
})

// --- Antigravity CLI

test("agy には置いた画像の閲覧だけを許可し、スキーマと順番を伝える", async (t) => {
  const { calls } = fakeCommand(
    t,
    "agy",
    `
    note(JSON.parse(readFileSync(args[args.indexOf("--json-schema") + 1], "utf8")))
    print({ status: "SUCCESS", structured_output: ${JSON.stringify(OUTPUT)} })
    `
  )
  const options = { provider: "antigravity", model: "test-model", root: ROOT } as const
  assert.deepEqual(await extract(PAGES, SCHEMA, options), OUTPUT)

  const [call] = calls()
  assert.ok(call)
  const images = [1, 2].map((page) => join(call.cwd, `page-000${page}.png`))
  assert.deepEqual(call.noted, SCHEMA)
  assert.ok(call.args.includes("--sandbox"))
  assert.ok(call.args.includes("--disable-slash-commands"))
  assert.ok(!call.args.includes("--dangerously-skip-permissions"))
  assert.equal(option(call, "--model"), "test-model")
  assert.equal(option(call, "--log-file"), join(dirname(call.cwd), "agy.log"))
  assert.deepEqual(JSON.parse(option(call, "--settings") ?? ""), {
    agentMode: "",
    toolPermission: "request-review",
    allowNonWorkspaceAccess: false,
    permissions: {
      allow: images.map((image) => `read_file(${image})`),
      deny: ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"],
    },
  })
  const prompt = option(call, "-p") ?? ""
  assert.match(prompt, /^# [^]*マスキング/)
  assert.ok(prompt.includes(TASK))
  assert.ok(prompt.endsWith(`1ページ: ${images[0]}\n2ページ: ${images[1]}`))
})

test("agy が画像を読めなかった結果や失敗は、成功として扱わない", async (t) => {
  const denied = [{ action: "read_file", display_name: "ReadFile" }]
  const success = { status: "SUCCESS", structured_output: OUTPUT }
  const cases = [
    [`print(${JSON.stringify({ ...success, denied_actions: denied })})`, "権限設定で拒否"],
    [`print(${JSON.stringify(success)}); process.exitCode = 1`, "接続状態"],
    [`print({ status: "ERROR", error: "quota: private" })`, "利用上限"],
    [`process.stderr.write("not logged in: private"); process.exitCode = 1`, "ログイン状態"],
    [`print("SUCCESS")`, "接続状態"],
  ] as const
  const options = { provider: "antigravity", root: ROOT } as const
  for (const [script, message] of cases) {
    fakeCommand(t, "agy", script)
    await assert.rejects(
      extract(PAGES, SCHEMA, options),
      (error: Error) => refused(message)(error) && !error.message.includes("private")
    )
  }
  fakeCommand(t, "other", "")
  await assert.rejects(
    extract(PAGES, SCHEMA, options),
    refused("Antigravity CLI（agy）をインストールしてください。")
  )
})

// --- Vertex AI

/** ADCのトークン発行と Vertex AI の代わりになる、このPC内のサーバー。 */
async function fakeVertex(t: TestContext, status: number, answer: object) {
  const received: { url?: string; headers: IncomingHttpHeaders; body: unknown }[] = []
  const server = createServer(async (request, response) => {
    const { url, headers } = request
    const token = url === "/token"
    received.push({ url, headers, body: await (token ? text(request) : json(request)) })
    response.writeHead(token ? 200 : status, { "content-type": "application/json" })
    response.end(
      JSON.stringify(
        token ? { access_token: "adc-token", token_type: "Bearer", expires_in: 3600 } : answer
      )
    )
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server.close())

  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const folder = temporaryFolder(t)
  const subject = join(folder, "subject")
  const credentials = join(folder, "adc.json")
  writeFileSync(subject, "test")
  writeFileSync(
    credentials,
    JSON.stringify({
      type: "external_account",
      audience:
        "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/a/providers/b",
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      token_url: `${origin}/token`,
      credential_source: { file: subject },
    })
  )
  process.env = {
    ...process.env,
    GOOGLE_APPLICATION_CREDENTIALS: credentials,
    GOOGLE_VERTEX_BASE_URL: origin,
  }
  return received
}

/** Vertex AI に送る依頼。 */
function vertexRequest(t: TestContext): Request {
  return {
    ...requestFor(t, "antigravity"),
    antigravity_mode: "sdk",
    project: "test-project",
    location: "asia-northeast1",
  }
}

test("sdk ではADCで Vertex AI に送り、全ページ、手順、nullを含むスキーマを渡す", async (t) => {
  const received = await fakeVertex(t, 200, {
    candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(OUTPUT) }] } }],
  })
  const nullable = { type: ["string", "null"], enum: ["1", "2", null], description: "預金種目" }
  const rewritten = {
    description: "預金種目",
    anyOf: [{ type: "string", enum: ["1", "2"] }, { type: "null" }],
  }
  const properties = { total: { type: ["integer", "null"] }, plain: { enum: ["a"] } }
  const schema = {
    ...SCHEMA,
    properties: { ...properties, kind: nullable, either: { oneOf: [nullable, SCHEMA] } },
  }
  const request = { ...vertexRequest(t), schema }
  assert.deepEqual(await readWithVertex(request), OUTPUT)

  const [token, call] = received
  assert.equal(token?.url, "/token")
  assert.ok(call)
  assert.match(
    call.url ?? "",
    /\/projects\/test-project\/locations\/asia-northeast1\/publishers\/google\/models\/test-model:generateContent$/
  )
  assert.equal(call.headers.authorization, "Bearer adc-token")
  assert.equal(call.headers["x-goog-api-key"], undefined)
  assert.deepEqual(call.body, {
    contents: [
      {
        role: "user",
        parts: [
          { text: TASK },
          ...request.images.map((path) => ({
            inlineData: { data: readFileSync(path, "base64"), mimeType: "image/png" },
          })),
        ],
      },
    ],
    systemInstruction: { role: "user", parts: [{ text: request.skill }] },
    generationConfig: {
      responseMimeType: "application/json",
      responseJsonSchema: {
        ...schema,
        properties: { ...properties, kind: rewritten, either: { oneOf: [rewritten, SCHEMA] } },
      },
    },
  })
  assert.equal(received.length, 2)

  // モデルを指定しなければ、以前の Antigravity SDK と同じ既定を使う。
  await readWithVertex({ ...request, model: "" })
  assert.match(received.at(-1)?.url ?? "", /\/models\/gemini-4-hydrogen:generateContent$/)
})

test("Vertex AI の失敗は、診断の文を含めずに伝える", async (t) => {
  for (const [status, message] of [
    [403, "ログイン状態または利用権限を確認してください。"],
    [404, "AI_MODEL に利用可能なモデルを指定してください。"],
    [429, "AIの利用上限に達しました。時間をおいて再試行してください。"],
    [400, "接続状態、モデル設定、JSON Schema を確認してください。"],
  ] as const) {
    await fakeVertex(t, status, { error: { code: status, message: "private", status: "ERROR" } })
    await assert.rejects(readWithVertex(vertexRequest(t)), { message })
  }
})

// --- 共通

test("応答しないコマンドは、決めた時間で止める", async () => {
  await assert.rejects(run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], 100), {
    message: "処理が時間内に完了しませんでした。",
  })
})

test("失敗の種類だけを決まった文で伝え、各社の診断は含めない", () => {
  const cases = [
    ["Rate limit for private@example.test on next invoice", "AIの利用上限に達しました。"],
    ["You've hit your usage limit. private", "AIの利用上限に達しました。"],
    ["Not logged in: private", "ログイン状態または利用権限を確認してください。"],
    ["Unknown model private", "AI_MODEL に利用可能なモデルを指定してください。"],
    ["Request timed out: private", "処理が時間内に完了しませんでした。"],
    ["private", "接続状態、モデル設定、JSON Schema を確認してください。"],
  ] as const
  for (const [detail, message] of cases) {
    const error = inferenceError(detail)
    assert.ok(error.message.startsWith(message), error.message)
    assert.ok(!error.message.includes("private"))
  }
})
