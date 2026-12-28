import { loadSettings } from "@invoice/core/settings"
import { Store } from "@invoice/core/store"

import { createApi, type Desk } from "./api"

let desk: Desk | undefined

/** 起動後の最初の要求で台帳を開き、以後も同じ設定を使う。開けなければ次の要求でやり直す。 */
function open(): Desk {
  if (!desk) {
    const settings = loadSettings({ demo: process.env.INVOICE_WEB_DEMO === "1" })
    const { database, demo, sender } = settings
    desk = { settings, store: new Store(database, { demo, sender }) }
  }
  return desk
}

export const respond = createApi(open)
