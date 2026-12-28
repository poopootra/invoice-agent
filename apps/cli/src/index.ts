/** 請求書デスクのコマンド。例: pnpm -s cli --demo list */

import { reportFailure } from "@invoice/mcp/command"

import { main } from "./main.ts"

// 台帳と全銀ファイルを、ほかの利用者から読めないようにする。
process.umask(0o077)
// `| head` のように、読む側が先に閉じたときは、残りを書かずに終わる。
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  process.exit(error.code === "EPIPE" ? 1 : reportFailure(error))
})
process.exitCode = await main(process.argv.slice(2))
