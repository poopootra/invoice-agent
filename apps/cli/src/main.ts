/** コマンドを選んで実行する。結果は標準出力に、不備は標準エラーに書く。 */

import { HelpRequest, UsageError, parse } from "@invoice/mcp/arguments"
import { LEDGER, enterCallerFolder, explain, reportFailure } from "@invoice/mcp/command"

import { AGENT_COMMANDS } from "./agent.ts"
import type { Command } from "./command.ts"
import { DESK_COMMANDS } from "./desk.ts"

const PROG = "pnpm -s cli"
const COMMANDS: Record<string, Command> = { ...DESK_COMMANDS, ...AGENT_COMMANDS }

/** 終了コードを返す。0は成功、1は処理の不備、2は指定の誤り。 */
export async function main(argv: string[]): Promise<number> {
  // --db の誤りはコマンドより先に見つかるため、どちらの形で伝えるかは全体から決めておく。
  let json = argv.some((word) => Object.hasOwn(AGENT_COMMANDS, word))
  const root = {
    prog: PROG,
    description: "請求書の取り込み・確認と、全銀総合振込データの検査・作成",
    arguments: LEDGER,
    exclusive: { names: ["db", "demo"] },
    strict: json,
    commands: Object.fromEntries(Object.entries(COMMANDS).map(([name, { help }]) => [name, help])),
  }
  try {
    enterCallerFolder("cli")
    const { values: ledger, unknown, rest } = parse(root, argv)
    const [name = "", ...given] = rest
    const command = Object.hasOwn(COMMANDS, name) && COMMANDS[name]
    if (!command) {
      const names = Object.keys(COMMANDS).join(", ")
      throw new UsageError(
        `argument action: invalid choice: '${name}' (choose from ${names})`,
        root
      )
    }
    json = Object.hasOwn(AGENT_COMMANDS, name)
    const { unknown: extra, run } = command.read(`${PROG} ${name}`, given)
    const words = [...unknown, ...extra]
    if (words.length) throw new UsageError(`unrecognized arguments: ${words.join(" ")}`, root)
    return await run(ledger)
  } catch (error) {
    if (error instanceof HelpRequest) {
      console.log(error.message)
      return 0
    }
    if (json) return reportFailure(error)
    if (error instanceof UsageError) {
      console.error(`${error.usage}\n${error.prog}: error: ${error.message}`)
      return 2
    }
    console.error(`エラー　${explain(error).error}`)
    return 1
  }
}
