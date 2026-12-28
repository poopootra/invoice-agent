/** コマンドの指定と処理の組と、請求先の選択。 */

import { companyKey } from "@invoice/core/clients"
import type { Store } from "@invoice/core/store"
import { type Arguments, type Syntax, type Values, parse } from "@invoice/mcp/arguments"
import type { Ledger } from "@invoice/mcp/command"
import { type Client, ValidationError } from "@invoice/schemas"

export interface Command {
  help: string
  /** 指定だけを読み取る。誤りがあれば、台帳を開く前に例外にする。 */
  read(
    prog: string,
    argv: string[]
  ): { unknown: string[]; run: (ledger: Ledger) => number | Promise<number> }
}

/** run は終了コードを返す。 */
export function command<A extends Arguments>(
  help: string,
  syntax: Omit<Syntax<A>, "prog">,
  run: (values: Values<A>, ledger: Ledger) => number | Promise<number>
): Command {
  return {
    help,
    read(prog, argv) {
      const { values, unknown } = parse({ ...syntax, prog }, argv)
      return { unknown, run: (ledger) => run(values, ledger) }
    },
  }
}

/** 対象の1社を選ぶ。会社名を省略できるのは、登録済みの請求先が1社だけのときに限る。 */
export function selectClient(store: Store, name?: string): Client {
  const clients = store.clients()
  if (!clients.length) {
    throw new ValidationError(
      "請求先が未登録です。serve で画面を開き、「設定」から登録してください。"
    )
  }
  const [client, ...others] = clients.filter(
    (client) =>
      name === undefined ||
      [client.name, ...client.aliases].some((known) => companyKey(known) === companyKey(name))
  )
  if (!client || others.length) {
    const names = clients.map((client) => client.name).join("、")
    throw new ValidationError(`--client に請求先を1社指定してください。登録済み　${names}`)
  }
  return client
}
