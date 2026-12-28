/** 描画した請求書のページだけを、選択したAIの公式クライアントに渡して抽出する。 */

import type { ChildProcess } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ValidationError } from "@invoice/schemas"

import type { Request } from "./job.ts"

// import した fork に渡すパスは、Next のビルドが取り込むファイルとして探す。実行時に決まる場所を渡せるよう、別の方法で受け取る。
const { fork } = process.getBuiltinModule("node:child_process")

const WORKER = "packages/ai/src/worker.ts"
const SKILL = ".agents/skills/invoice-structure/SKILL.md"
const TIMEOUT = 600_000
const PNG_SIGNATURE = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
const NAMES = { chatgpt: "ChatGPT（Codex）", claude: "Claude", antigravity: "Antigravity" }

/** 普段のログインに優先される認証情報と送信先、Node.js の動作を変える指定。ワーカーに渡さない。 */
const OVERRIDES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_PROFILE",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_SIMPLE",
  "CLAUDECODE",
  "CODEX_ACCESS_TOKEN",
  "CODEX_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_GENAI_API_VERSION",
  "GOOGLE_GENAI_USE_ENTERPRISE",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_VERTEX_BASE_URL",
  "NODE_OPTIONS",
  "NODE_PATH",
]

export interface ExtractOptions {
  provider: Request["provider"]
  /** 空なら、各サービスの既定のモデルを使う。 */
  model?: string
  /** antigravity の利用経路。cli は agy の既存ログイン、sdk は Vertex AI と Google Cloud のADC。 */
  antigravity_mode?: Request["antigravity_mode"]
  project?: string
  location?: string
  /** スキルとワーカーがある、アプリのフォルダ。 */
  root: string
}

class Expired extends Error {}

/** 1件分のページ画像（PNG）を順に渡し、スキーマに沿ったJSONオブジェクトを受け取る。 */
export async function extract(
  pages: readonly Buffer[],
  schema: object,
  options: ExtractOptions
): Promise<Record<string, unknown>> {
  const { provider, model = "", antigravity_mode = "cli" } = options
  const { project = "", location = "global", root } = options
  const vertex = provider === "antigravity" && antigravity_mode === "sdk"
  const name = vertex ? "Vertex AI" : NAMES[provider]
  if (vertex && !project.trim()) {
    throw new ValidationError("Vertex AI を使うには GOOGLE_CLOUD_PROJECT を指定してください。")
  }
  if (!pages.length || !pages.every((page) => page.subarray(0, 8).equals(PNG_SIGNATURE))) {
    throw new ValidationError("請求書を描画したPNG画像が必要です。")
  }
  const skill = await readSkill(root)
  const request = { provider, model, antigravity_mode, project, location, schema, skill }

  let reply: unknown
  let folder: string | undefined
  try {
    folder = await mkdtemp(join(tmpdir(), "invoice-agent-"))
    const workspace = join(folder, "pages")
    await mkdir(workspace, { mode: 0o700 })
    const images = pages.map((page, index) => {
      const number = String(index + 1).padStart(4, "0")
      return { path: join(workspace, `page-${number}.png`), page }
    })
    for (const { path, page } of images) await writeFile(path, page)
    reply = await worker.run(root, {
      ...request,
      workspace,
      images: images.map(({ path }) => path),
    })
  } catch (error) {
    throw new ValidationError(
      error instanceof Expired
        ? `${name} の抽出が時間内に完了しませんでした。`
        : `${name} の抽出処理を開始できませんでした。`
    )
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true })
  }

  if (!isObject(reply)) {
    throw new ValidationError(`${name} から有効な抽出結果を取得できませんでした。`)
  }
  if (reply.error) throw new ValidationError(`${name} の抽出に失敗しました。${reply.error}`)
  if (!isObject(reply.data)) {
    throw new ValidationError(`${name} から指定スキーマのJSONオブジェクトを取得できませんでした。`)
  }
  return reply.data
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** スキルの説明欄を除いた本文。 */
async function readSkill(root: string): Promise<string> {
  const text = await readFile(join(root, SKILL), "utf8").catch(() => "")
  const [, , ...body] = text.split("---")
  if (!body.length) {
    throw new ValidationError("請求書抽出スキルの SKILL.md を読み込めませんでした。")
  }
  return body.join("---").trim()
}

/** テストでは run だけを差し替え、AIに接続せずに前後の処理を確かめる。 */
export const worker = { run }

/**
 * 各社のクライアントを、ページ画像だけを置いたフォルダで別のプロセスとして動かす。
 * 応答は { data } か { error }。このプロセスが途中で終わった場合は、ワーカーが自分で片付ける。
 */
async function run(root: string, request: Request): Promise<unknown> {
  const env = { ...process.env }
  for (const name of Object.keys(env)) {
    // 台帳の場所や振込元の口座など、アプリの設定も渡さない。
    if (OVERRIDES.includes(name) || /^(INVOICE|ZENGIN)_/.test(name)) delete env[name]
  }
  const child = fork(join(root, WORKER), {
    cwd: request.workspace,
    env,
    execArgv: [],
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  })
  let reply: unknown
  child.once("message", (message) => {
    reply = message
  })
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    stop(child)
  }, TIMEOUT)
  try {
    // 渡せなければ、起動の失敗か応答のない終了として伝える。受け取らないエラーはアプリを落とす。
    child.send(request, () => {})
    await once(child, "close")
  } catch (error) {
    stop(child)
    throw error
  } finally {
    clearTimeout(timer)
  }
  if (expired) throw new Expired()
  if (reply === undefined) throw new Error("The extraction worker ended without a reply.")
  return reply
}

/** ワーカーが起動したコマンドも含めて止める。 */
function stop({ pid }: ChildProcess): void {
  try {
    if (pid) process.kill(-pid, "SIGKILL")
  } catch {
    // すでに終わっている。
  }
}
