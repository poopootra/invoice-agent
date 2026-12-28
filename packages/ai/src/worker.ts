/**
 * 各社の公式クライアントを、アプリとは別のプロセスで動かす。
 *
 * Node.js がそのまま読み込むため、型を消すだけで動く書き方に限り、相対パスには .ts を付ける。
 */

import { rmSync } from "node:fs"
import { dirname } from "node:path"

import { inferenceError, ProviderError, type Reply, type Request } from "./job.ts"

/** 選ばれたAIのクライアントだけを読み込む。 */
async function read(request: Request): Promise<unknown> {
  switch (request.provider) {
    case "chatgpt":
      return (await import("./chatgpt.ts")).readWithCodex(request)
    case "claude":
      return (await import("./claude.ts")).readWithClaude(request)
    case "antigravity":
      return request.antigravity_mode === "cli"
        ? (await import("./antigravity.ts")).readWithAntigravity(request)
        : (await import("./vertex.ts")).readWithVertex(request)
  }
}

async function answer(request: Request): Promise<Reply> {
  try {
    return { data: await read(request) }
  } catch (error) {
    const known = error instanceof ProviderError ? error : inferenceError(String(error))
    return { error: known.message }
  }
}

process.once("message", async (request: Request) => {
  // アプリが先に終わったら、画像を消し、起動したコマンドごと止まる。
  process.once("disconnect", () => {
    rmSync(dirname(request.workspace), { recursive: true, force: true })
    process.kill(-process.pid, "SIGKILL")
  })
  process.send?.(await answer(request), () => process.exit())
})
