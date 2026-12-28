import { halfwidthKana, type Client, type Sender, type Spec } from "@invoice/schemas"

/** 検証用台帳の出金口座に使う架空の銀行。通常の台帳には登録できない。 */
const DEMO_BANK = "0000"

/** 依頼人の入力欄。桁数と使える文字の検査はサーバーが行う。 */
export const SENDER_FIELDS: Record<keyof Sender, Spec> = {
  client_code: { title: "依頼人コード（10桁）", type: "string" },
  name_kana: { title: "依頼人名（半角カナ）", type: "string" },
  bank_code: { title: "銀行コード（4桁）", type: "string" },
  branch_code: { title: "支店コード（3桁）", type: "string" },
  account_type: { title: "預金種目", type: "string", enum: ["1", "2", "9"] },
  account_number: { title: "口座番号（1〜7桁）", type: "string" },
}
const SENDER_NAMES = Object.keys(SENDER_FIELDS) as (keyof Sender)[]

export type ClientInput = Omit<Client, "id" | "revision">

/** 設定の入力欄。別名は1行に1つ、入力していない依頼人は空文字で持つ。 */
export interface ClientDraft {
  name: string
  aliases: string
  sender: Sender
}

export function draftOf(client: Client | null, demo: boolean): ClientDraft {
  return {
    name: client?.name ?? "",
    aliases: client?.aliases.join("\n") ?? "",
    sender: client?.sender ?? {
      client_code: "",
      name_kana: "",
      bank_code: demo ? DEMO_BANK : "",
      branch_code: "",
      account_type: "",
      account_number: "",
    },
  }
}

// 小さいカナと長音は全銀ファイルで使えない。
const UNUSABLE = "ァィゥェォッャュョヮー"
const REPLACEMENT = "アイウエオツヤユヨワ-"

function bankKana(text: string): string {
  const usable = Array.from(text.normalize("NFKC").toUpperCase().trim(), (char) => {
    const index = UNUSABLE.indexOf(char)
    return index < 0 ? char : REPLACEMENT.charAt(index)
  }).join("")
  // 半角にするのはカナだけにする。使えない記号は入力のまま残し、保存時の検査で知らせる。
  return usable.replace(/[ァ-ヺ]+/g, (kana) => halfwidthKana(kana))
}

function code(text: string): string {
  return text.normalize("NFKC").replace(/\s/g, "")
}

/** 入力を終えた欄を保存する表記に揃える。全角で入力した数字とカナも受け付ける。 */
export function tidy({ name, aliases, sender }: ClientDraft): ClientDraft {
  const lines = aliases.split("\n").map((line) => line.trim())
  return {
    name: name.trim(),
    aliases: [...new Set(lines.filter(Boolean))].join("\n"),
    sender: {
      client_code: code(sender.client_code),
      name_kana: bankKana(sender.name_kana),
      bank_code: code(sender.bank_code),
      branch_code: code(sender.branch_code),
      account_type: sender.account_type,
      account_number: code(sender.account_number),
    },
  }
}

export function isChanged(draft: ClientDraft, client: Client | null, demo: boolean): boolean {
  return JSON.stringify(tidy(draft)) !== JSON.stringify(tidy(draftOf(client, demo)))
}

/** 固定した銀行コードのほかに入力がなければ、依頼人は未設定のまま登録する。 */
function hasSender(sender: Sender, demo: boolean): boolean {
  return SENDER_NAMES.some((name) => sender[name] && !(demo && name === "bank_code"))
}

/** 保存する前に直す入力欄と理由。 */
export function problemOf(
  { name, sender }: ClientDraft,
  demo: boolean
): { field: string; message: string } | null {
  if (!name) return { field: "name", message: "会社名を入力してください。" }
  if (!hasSender(sender, demo)) return null
  const missing = SENDER_NAMES.filter((field) => !sender[field])
  if (missing[0]) {
    const titles = missing.map((field) => `「${SENDER_FIELDS[field].title}」`).join("")
    return {
      field: missing[0],
      message: `依頼人の${titles}を入力してください。依頼人を登録しない場合は、入力した欄を空にしてください。`,
    }
  }
  if (!demo && sender.bank_code === DEMO_BANK) {
    return {
      field: "bank_code",
      message: "銀行コード0000は使用できません。出金口座の銀行コードを入力してください。",
    }
  }
  return null
}

export function inputOf({ name, aliases, sender }: ClientDraft, demo: boolean): ClientInput {
  return {
    name,
    aliases: aliases ? aliases.split("\n") : [],
    sender: hasSender(sender, demo) ? sender : null,
  }
}

/** 保存した結果を、古い一覧が届いても元に戻さないように重ねる。 */
export function latestClients(clients: Client[], saved: Client[]): Client[] {
  const latest = new Map<number, Client>()
  for (const client of [...clients, ...saved]) {
    const known = latest.get(client.id)
    if (!known || client.revision > known.revision) latest.set(client.id, client)
  }
  return [...latest.values()]
}
