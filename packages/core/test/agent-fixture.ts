/** AIが画面を使わずに呼ぶ操作のテストで共有する、2社の請求書がある検証用台帳。 */
import assert from "node:assert/strict"
import path from "node:path"
import type { TestContext } from "node:test"

import type { Client } from "@invoice/schemas"

import { InvoiceTools } from "../src/agent.ts"
import { Store, type InvoiceDetail } from "../src/store.ts"
import { CLIENT, DEMO_CSV, Desk, REGISTERED_KANA, SENDER, TRANSFER_DATE } from "./ledger-fixture.ts"

export const DATE = "2027-01-15"
export const OTHER = "株式会社テスト港南"
export const OTHER_ALIAS = "港南本社"
export const OTHER_SENDER = { ...SENDER, client_code: "1111111111", account_number: "7654321" }
/** どの結果にも含めない、依頼人と振込先の口座の値と項目名。 */
const SECRETS = [
  ...["0012345", REGISTERED_KANA, SENDER.name_kana, SENDER.client_code, "1111111111", "7654321"],
  ...["bank_", "branch_", "account_", "client_code", "kana", "source_path", "memo"],
]

/** 口座と依頼人の情報を含まない、JSONにできる結果。 */
export function assertPrivate(result: unknown): void {
  const text = JSON.stringify(result)
  assert.deepEqual(JSON.parse(text), result)
  for (const secret of SECRETS) assert.ok(!text.includes(secret), secret)
}

export class AgentDesk extends Desk {
  readonly other: Client
  tools: InvoiceTools
  /** 保存先を省略したときのフォルダ。 */
  readonly exports: string

  constructor(t: TestContext) {
    super(t)
    this.importMaster()
    this.other = this.store.addClient({
      name: OTHER,
      aliases: [OTHER_ALIAS],
      sender: OTHER_SENDER,
    })
    this.importMaster(this.other)
    this.tools = new InvoiceTools(this.store, { newline: "none" })
    this.exports = path.join(this.folder, "exports")
  }

  approved(number: string, fields: Parameters<Desk["add"]>[1] = {}): InvoiceDetail {
    return this.save(this.add(number, fields))
  }

  /** 請求額1,100円のうち、1,000円だけを振り込む請求書。 */
  discounted(number: string): InvoiceDetail {
    const { id, revision, data } = this.add(number)
    return this.store.save(id, { revision, data, amount: 1000, memo: "値引き", approve: true })
  }

  /** 全状態と未分類、ほかの会社の請求書を1件ずつ。 */
  everyState() {
    const returned = this.move(this.export(this.approved("RETURNED")), "draft")
    return {
      new: this.discounted("NEW"),
      returned: this.save(returned),
      exported: this.export(this.approved("EXPORTED")),
      draft: this.add("DRAFT", { scan: "scan-1" }),
      paid: this.move(this.add("PAID"), "paid"),
      unassigned: this.add("UNKNOWN", { recipient: "未登録商店" }),
      other: this.approved("OTHER", { recipient: OTHER_ALIAS }),
    }
  }

  /** 通常台帳を新しく作って切り替え、架空の口座の請求書を1件だけ確認済みにする。 */
  useNormalLedger(file: string): InvoiceDetail {
    const sender = { ...SENDER, bank_code: "0001" }
    const master = DEMO_CSV.toString().replaceAll(",0000,", ",0001,")
    this.store = new Store(path.join(this.folder, file))
    this.client = this.store.addClient({ name: CLIENT, aliases: [], sender })
    this.importMaster(this.client, Buffer.from(master))
    this.tools = new InvoiceTools(this.store, { newline: "none" })
    return this.approved("REAL", { bank_code: "0001" })
  }

  /** プレビューし、その内容のまま確定する。番号を省略すると未出力の確認済みすべて。 */
  create(
    ids?: number[],
    options: { client_id?: number; allow_reexport?: boolean } = {},
    tools = this.tools
  ) {
    const target = {
      client_id: this.client.id,
      transfer_date: DATE,
      ...options,
      ...(ids && { invoice_ids: ids }),
    }
    const { preview_id } = tools.previewZengin(target)
    return tools.exportZengin({ ...target, preview_id, confirmed: true })
  }
}

/** 台帳のうち、出力で変わるもの。 */
export function ledgerState(store: Store) {
  const rows = store.summaries().map(({ id, status, revision }) => [id, status, revision])
  return { rows, history: store.history() }
}

export { CLIENT, SENDER, TRANSFER_DATE }
