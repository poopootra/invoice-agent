/** 作成済みの全銀ファイルを保存し、指定した回数目のファイル操作で強制終了する別プロセス。 */
import fs from "node:fs"

import { InvoiceTools } from "../src/agent.ts"
import { Store } from "../src/store.ts"

const [ledger = "", folder = "", stop] = process.argv.slice(2)
let step = 0

function checkpoint(): void {
  step += 1
  if (step === Number(stop)) process.kill(process.pid, "SIGKILL")
}

const { writeFileSync } = fs
fs.writeFileSync = (file, data, options) => {
  checkpoint()
  if (Buffer.isBuffer(data)) {
    // 半分だけ書いたところで終わる場合。書き直せるように、その内容は消しておく。
    writeFileSync(file, data.subarray(0, data.length / 2), options)
    checkpoint()
    fs.unlinkSync(String(file))
  }
  writeFileSync(file, data, options)
  checkpoint()
}
for (const name of ["linkSync", "rmSync"] as const) {
  const original: (...args: never[]) => void = fs[name]
  Object.assign(fs, {
    [name]: (...args: never[]) => {
      checkpoint()
      original(...args)
      checkpoint()
    },
  })
}

const tools = new InvoiceTools(new Store(ledger, { demo: true }), { newline: "none" }, folder)
tools.downloadZengin(1)
