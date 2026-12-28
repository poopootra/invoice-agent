/** 別のプロセスで台帳を開き、合図を受けてから操作を1つだけ行う。 */
import { Store, type StoreOptions } from "../src/store"

export interface Job {
  path: string
  options: StoreOptions
  method: "clients" | "addClient" | "save" | "changeStatus" | "batch"
  args: unknown[]
}

export interface Outcome {
  value?: unknown
  error?: string
}

function run({ path, options, method, args }: Job): Outcome {
  try {
    const store = new Store(path, options)
    return { value: Reflect.apply(store[method], store, args) }
  } catch (error) {
    return { error: String(error) }
  }
}

process.once("message", (job: Job) => process.send?.(run(job), () => process.disconnect()))
process.send?.("準備完了")
