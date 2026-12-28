/** 画面・CLI・MCPから受け取る値の検査。同じ名前の型は types.ts がここから求める。 */

import { z } from "zod"

export const statusSchema = z.enum(["draft", "approved", "exported", "paid"])

/** 項目の過不足と型だけを確かめる。桁数と使える文字は @invoice/zengin の senderIssues が見る。 */
export const senderSchema = z.strictObject({
  client_code: z.string(),
  name_kana: z.string(),
  bank_code: z.string(),
  branch_code: z.string(),
  account_type: z.string(),
  account_number: z.string(),
})
