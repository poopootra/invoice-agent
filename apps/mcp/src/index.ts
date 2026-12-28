/** AIアプリが起動するMCPサーバー。例: pnpm -s mcp --demo */

import { HelpRequest, UsageError, parse } from "./arguments.ts"
import { LEDGER, OUTPUT, enterCallerFolder, reportFailure, startServer } from "./command.ts"

const SYNTAX = {
  prog: "pnpm -s mcp",
  description:
    "請求書の一覧と全銀出力の操作を、AIアプリに提供する。通信は標準入出力で行い、接続が閉じると終わる。",
  arguments: { ...LEDGER, ...OUTPUT },
  exclusive: { names: ["db", "demo"] },
  strict: true,
}

function main(argv: string[]): number {
  try {
    enterCallerFolder("mcp")
    const { values, unknown } = parse(SYNTAX, argv)
    if (unknown.length) {
      throw new UsageError(`unrecognized arguments: ${unknown.join(" ")}`, SYNTAX)
    }
    startServer(values, values.output_dir)
    return 0
  } catch (error) {
    if (!(error instanceof HelpRequest)) return reportFailure(error)
    console.log(error.message)
    return 0
  }
}

// 作成するファイルを、ほかの利用者から読めないようにする。
process.umask(0o077)
process.exitCode = main(process.argv.slice(2))
