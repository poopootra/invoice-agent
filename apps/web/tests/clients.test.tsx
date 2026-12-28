import type { Client, Listing } from "@invoice/schemas"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, onTestFinished, test, vi } from "vitest"

import { ClientsDialog, type ClientDialogProps } from "@/components/clients-dialog"
import { ConfirmProvider } from "@/components/confirm"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { api, ApiError } from "@/lib/api"
import { draftOf, tidy } from "@/lib/clients"

import { closeDialog, dialog, openDesk, startServer } from "./desk"

const MIHON: Client = {
  id: 1,
  name: "株式会社見本商事",
  aliases: ["見本商事"],
  sender: {
    client_code: "1234567890",
    name_kana: "ｶ)ﾐﾎﾝｼﾖｳｼﾞ",
    bank_code: "0001",
    branch_code: "001",
    account_type: "1",
    account_number: "0000001",
  },
  revision: 4,
}
const KAKUU: Client = {
  id: 2,
  name: "架空商事株式会社",
  aliases: [],
  sender: null,
  revision: 7,
}

afterEach(() => vi.restoreAllMocks())

function open(clients: Client[], props: Partial<ClientDialogProps> = {}) {
  const calls = {
    onLeave: vi.fn(async () => true),
    onReplaced: vi.fn(async () => {}),
    onClose: vi.fn(),
  }
  const view = (clients: Client[]) => (
    <TooltipProvider>
      <ConfirmProvider>
        <ClientsDialog clients={clients} initialId={null} demo={false} {...calls} {...props} />
      </ConfirmProvider>
      <Toaster />
    </TooltipProvider>
  )
  const { rerender } = render(view(clients))
  return {
    ...calls,
    user: userEvent.setup(),
    /** 親が一覧を読み直した後の状態にする。 */
    update: (clients: Client[]) => rerender(view(clients)),
  }
}

async function answer(name: string) {
  const question = within(await screen.findByRole("alertdialog"))
  await userEvent.click(question.getByRole("button", { name }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
}

test("請求先がなければ登録から始め、依頼人が未設定でも会社だけを登録できる", async () => {
  const create = vi
    .spyOn(api, "createClient")
    .mockImplementation(async (input) => ({ ...input, id: 3, revision: 1 }))
  const { user, onReplaced } = open([])
  const form = await dialog("請求先を追加")
  await user.click(form.getByRole("button", { name: "保存" }))
  expect(form.getByRole("alert")).toHaveTextContent("会社名を入力してください。")
  expect(form.getByLabelText("会社名")).toHaveFocus()
  expect(create).not.toHaveBeenCalled()

  await user.type(form.getByLabelText("会社名"), "　架空商事株式会社 ")
  await user.type(form.getByLabelText("別名（1行に1つ）"), "架空商事\n\n KAKUU \n架空商事")
  await user.click(form.getByRole("button", { name: "保存" }))
  const list = await dialog("請求先の設定")
  expect(create.mock.calls).toEqual([
    [{ name: "架空商事株式会社", aliases: ["架空商事", "KAKUU"], sender: null }],
  ])
  expect(onReplaced).toHaveBeenCalledOnce()
  // 親の一覧がまだ古くても、登録した会社を示す。
  const row = within(list.getByRole("row", { name: /架空商事株式会社/ }))
  expect(row.getByText("別名 架空商事、KAKUU")).toBeInTheDocument()
  expect(row.getByText("未設定")).toBeInTheDocument()
  expect(await screen.findByText("「架空商事株式会社」を保存しました。")).toBeInTheDocument()
})

test("選んだ会社の番号と版だけで保存し、ほかの会社の依頼人を持ち込まない", async () => {
  const save = vi
    .spyOn(api, "updateClient")
    .mockImplementation(async (client) => ({ ...client, revision: client.revision + 1 }))
  const { user, update } = open([MIHON, KAKUU])
  const list = await dialog("請求先の設定")
  await user.click(list.getByRole("button", { name: "編集（株式会社見本商事）" }))
  expect((await dialog("請求先を編集")).getByLabelText("依頼人名（半角カナ）")).toHaveValue(
    "ｶ)ﾐﾎﾝｼﾖｳｼﾞ"
  )
  await user.click(screen.getByRole("button", { name: "請求先一覧" }))
  await user.click(await screen.findByRole("button", { name: "編集（架空商事株式会社）" }))

  const form = await dialog("請求先を編集")
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription("架空商事株式会社")
  expect(form.getByLabelText("依頼人名（半角カナ）")).toHaveValue("")
  expect(form.getByRole("button", { name: "保存" })).toBeDisabled()
  await user.type(form.getByLabelText("依頼人コード（10桁）"), "０９８７６５４３２１")
  await user.type(form.getByLabelText("依頼人名（半角カナ）"), "カクウショウジ（カ")
  await user.type(form.getByLabelText("銀行コード（4桁）"), "0001")
  await user.type(form.getByLabelText("支店コード（3桁）"), "002")
  await user.selectOptions(form.getByLabelText("預金種目"), "当座")
  await user.type(form.getByLabelText("口座番号（1〜7桁）"), "0000042")
  // 保存する表記を、送る前に欄で確かめられる。
  expect(form.getByLabelText("依頼人コード（10桁）")).toHaveValue("0987654321")
  expect(form.getByLabelText("依頼人名（半角カナ）")).toHaveValue("ｶｸｳｼﾖｳｼﾞ(ｶ")
  await user.click(form.getByRole("button", { name: "保存" }))

  const after = await dialog("請求先の設定")
  expect(save.mock.calls).toEqual([
    [
      {
        ...KAKUU,
        sender: {
          client_code: "0987654321",
          name_kana: "ｶｸｳｼﾖｳｼﾞ(ｶ",
          bank_code: "0001",
          branch_code: "002",
          account_type: "2",
          account_number: "0000042",
        },
      },
    ],
  ])
  // 遅れて届いた古い一覧で、保存した内容を元に戻さない。
  update([MIHON, KAKUU])
  expect(after.getByRole("row", { name: /架空商事株式会社/ })).toHaveTextContent("ｶｸｳｼﾖｳｼﾞ(ｶ")
  expect(after.getByRole("row", { name: /株式会社見本商事/ })).toHaveTextContent("ｶ)ﾐﾎﾝｼﾖｳｼﾞ")
})

test("検証用台帳の銀行コードは0000に固定し、ほかの欄を空にすると依頼人は未設定になる", async () => {
  const save = vi
    .spyOn(api, "updateClient")
    .mockImplementation(async (client) => ({ ...client, revision: client.revision + 1 }))
  const { user } = open([KAKUU], { demo: true, initialId: 2 })
  const form = await dialog("請求先を編集")
  const bank = form.getByLabelText("銀行コード（4桁）")
  expect(bank).toHaveValue("0000")
  expect(bank).toHaveAttribute("readonly")

  await user.type(form.getByLabelText("依頼人名（半角カナ）"), "ﾃｽﾄ")
  await user.click(form.getByRole("button", { name: "保存" }))
  expect(form.getByRole("alert")).toHaveTextContent(
    "依頼人の「依頼人コード（10桁）」「支店コード（3桁）」「預金種目」「口座番号（1〜7桁）」を入力してください。"
  )
  expect(form.getByLabelText("依頼人コード（10桁）")).toHaveFocus()
  expect(save).not.toHaveBeenCalled()

  await user.clear(form.getByLabelText("依頼人名（半角カナ）"))
  await user.type(form.getByLabelText("別名（1行に1つ）"), "架空商事")
  await user.click(form.getByRole("button", { name: "保存" }))
  await dialog("請求先の設定")
  expect(save.mock.calls).toEqual([[{ ...KAKUU, aliases: ["架空商事"], sender: null }]])
})

test("通常の台帳では、銀行コード0000の依頼人を保存しない", async () => {
  const save = vi.spyOn(api, "updateClient")
  const { user, onLeave } = open([{ ...MIHON, sender: null }], { initialId: 1 })
  const form = await dialog("請求先を編集")
  for (const [label, value] of [
    ["依頼人コード（10桁）", "1234567890"],
    ["依頼人名（半角カナ）", "ﾐﾎﾝ"],
    ["銀行コード（4桁）", "００００"],
    ["支店コード（3桁）", "001"],
    ["口座番号（1〜7桁）", "1"],
  ] as const) {
    await user.type(form.getByLabelText(label), value)
  }
  await user.selectOptions(form.getByLabelText("預金種目"), "普通")
  await user.click(form.getByRole("button", { name: "保存" }))
  expect(form.getByRole("alert")).toHaveTextContent("銀行コード0000は使用できません。")
  expect(form.getByLabelText("銀行コード（4桁）")).toHaveFocus()
  expect(onLeave).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

test("保存していない入力は会社名を示して確かめ、破棄した内容を別の会社に残さない", async () => {
  const { user, onClose } = open([MIHON, KAKUU], { initialId: 1 })
  const form = await dialog("請求先を編集")
  await user.type(form.getByLabelText("別名（1行に1つ）"), "\n書きかけ")
  await user.click(form.getByRole("button", { name: "請求先一覧" }))
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleDescription(
    "「株式会社見本商事」の設定で入力した内容は元に戻せません。"
  )
  await answer("キャンセル")
  expect(form.getByLabelText("別名（1行に1つ）")).toHaveValue("見本商事\n書きかけ")

  await user.click(form.getByRole("button", { name: "請求先一覧" }))
  await answer("変更を破棄")
  await user.click(await screen.findByRole("button", { name: "編集（架空商事株式会社）" }))
  const other = await dialog("請求先を編集")
  expect(other.getByLabelText("会社名")).toHaveValue("架空商事株式会社")
  expect(other.getByLabelText("別名（1行に1つ）")).toHaveValue("")

  // 「閉じる」でも同じように確かめる。
  await user.type(other.getByLabelText("会社名"), "X")
  await user.click(other.getByRole("button", { name: "閉じる" }))
  await answer("キャンセル")
  expect(onClose).not.toHaveBeenCalled()
  await user.click(other.getByRole("button", { name: "閉じる" }))
  await answer("変更を破棄")
  expect(onClose).toHaveBeenCalledOnce()
})

test("ブラウザの「戻る」でも、保存していない入力を黙って閉じない", async () => {
  window.history.replaceState(null, "", "/invoices/1")
  window.history.pushState(null, "", "/")
  // 画面全体の「戻る」の処理に当たる。
  const desk = vi.fn()
  window.addEventListener("popstate", desk)
  onTestFinished(() => window.removeEventListener("popstate", desk))

  const { user, onClose } = open([MIHON], { initialId: 1 })
  const form = await dialog("請求先を編集")
  await user.type(form.getByLabelText("会社名"), "X")
  const unload = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(unload)
  expect(unload.defaultPrevented).toBe(true)
  window.history.back()
  await answer("キャンセル")
  expect(window.location.pathname).toBe("/")
  expect(form.getByLabelText("会社名")).toHaveValue("株式会社見本商事X")
  expect(desk).not.toHaveBeenCalled()

  window.history.back()
  await answer("変更を破棄")
  expect(onClose).toHaveBeenCalledOnce()
})

test("会社名を変えるときは、登録済みの内容を引き継ぐことを確かめてから保存する", async () => {
  const save = vi
    .spyOn(api, "updateClient")
    .mockImplementation(async (client) => ({ ...client, revision: client.revision + 1 }))
  const { user } = open([MIHON], { initialId: 1 })
  const form = await dialog("請求先を編集")
  const name = form.getByLabelText("会社名")
  await user.clear(name)
  await user.type(name, "別会社")
  const question = /^「株式会社見本商事」の顧客マスターと依頼人を引き継ぎます。/
  const oldName = /「株式会社見本商事」宛ての請求書が未分類になることがあります。$/
  await user.click(form.getByRole("button", { name: "保存" }))
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleDescription(question)
  expect(screen.getByRole("alertdialog")).toHaveAccessibleDescription(oldName)
  await answer("キャンセル")
  expect(save).not.toHaveBeenCalled()
  expect(name).toHaveValue("別会社")

  // 元の会社名を別名に残せば、その案内は要らない。
  await user.type(form.getByLabelText("別名（1行に1つ）"), "\n株式会社見本商事")
  await user.click(form.getByRole("button", { name: "保存" }))
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleDescription(question)
  expect(screen.getByRole("alertdialog")).not.toHaveAccessibleDescription(oldName)
  await answer("会社名を変更")
  await dialog("請求先の設定")
  expect(save.mock.calls).toEqual([
    [{ ...MIHON, name: "別会社", aliases: ["見本商事", "株式会社見本商事"] }],
  ])
})

test("別の画面で変更された会社は上書きせず、最新の内容から編集し直せる", async () => {
  const save = vi
    .spyOn(api, "updateClient")
    .mockRejectedValue(new ApiError("他の画面で変更されています。", 409))
  const latest = { ...MIHON, aliases: ["見本商事", "ミホン"], revision: 5 }
  const onReplaced = vi.fn(async () => update([latest]))
  const { user, update } = open([MIHON], { initialId: 1, onReplaced })
  const form = await dialog("請求先を編集")
  const aliases = form.getByLabelText("別名（1行に1つ）")
  await user.type(aliases, "\n自分の入力")
  await user.click(form.getByRole("button", { name: "保存" }))
  expect(await form.findByText("他の画面で変更されています。")).toBeInTheDocument()
  expect(aliases).toHaveValue("見本商事\n自分の入力")
  await user.click(form.getByRole("button", { name: "保存" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  // 相手の変更を見ないまま、新しい版に重ねて保存しない。
  expect(save.mock.calls.map(([client]) => client.revision)).toEqual([4, 4])

  await waitFor(() => expect(form.getByRole("button", { name: "請求先一覧" })).toBeEnabled())
  await user.click(form.getByRole("button", { name: "請求先一覧" }))
  await answer("変更を破棄")
  await user.click(await screen.findByRole("button", { name: "編集（株式会社見本商事）" }))
  const again = await dialog("請求先を編集")
  expect(again.queryByRole("alert")).not.toBeInTheDocument()
  expect(again.getByLabelText("別名（1行に1つ）")).toHaveValue("見本商事\nミホン")
})

test("設定で登録した会社の依頼人とマスターを、ほかの会社と分けて台帳に保存する", async () => {
  const server = await startServer()
  const { clients: before } = await server.request<Listing>("GET", "/api/invoices")
  const registered = before[0]?.name ?? ""
  const user = await openDesk()
  await user.click(screen.getByRole("button", { name: "設定" }))
  await user.click((await dialog("請求先の設定")).getByRole("button", { name: "請求先を追加" }))
  const form = await dialog("請求先を追加")
  const name = form.getByLabelText("会社名")
  await user.type(name, registered)
  await user.click(form.getByRole("button", { name: "保存" }))
  // 登録済みの会社と重なる理由を示し、入力を残す。
  expect(await form.findByRole("alert")).toHaveTextContent(`「${registered}」`)
  await user.clear(name)
  await user.type(name, "株式会社追加商会")
  await user.type(form.getByLabelText("別名（1行に1つ）"), "追加商会")
  await user.type(form.getByLabelText("依頼人コード（10桁）"), "１２３４５６７８９０")
  await user.type(form.getByLabelText("依頼人名（半角カナ）"), "カ）ツイカショウカイ")
  await user.type(form.getByLabelText("支店コード（3桁）"), "009")
  await user.selectOptions(form.getByLabelText("預金種目"), "当座")
  await user.type(form.getByLabelText("口座番号（1〜7桁）"), "0000042")
  await user.click(form.getByRole("button", { name: "保存" }))
  const list = await dialog("請求先の設定")
  const row = list.getByRole("row", { name: /株式会社追加商会/ })
  expect(row).toHaveTextContent("ｶ)ﾂｲｶｼﾖｳｶｲ")
  const { clients: after } = await server.request<Listing>("GET", "/api/invoices")
  expect(after).toEqual([
    ...before,
    {
      id: expect.any(Number),
      name: "株式会社追加商会",
      aliases: ["追加商会"],
      sender: {
        client_code: "1234567890",
        name_kana: "ｶ)ﾂｲｶｼﾖｳｶｲ",
        bank_code: "0000",
        branch_code: "009",
        account_type: "2",
        account_number: "0000042",
      },
      revision: expect.any(Number),
    },
  ])

  await closeDialog(user)
  await user.click(screen.getByRole("button", { name: "顧客マスター" }))
  const master = await dialog("顧客マスター")
  await user.selectOptions(master.getByLabelText("請求先"), "株式会社追加商会")
  expect(await master.findByText("登録口座がありません")).toBeInTheDocument()
  await user.selectOptions(master.getByLabelText("請求先"), registered)
  expect(await master.findByText("請求元の登録口座 2件")).toBeInTheDocument()
})

test("編集中の請求書を残すことを選んだら、設定も保存しない", async () => {
  const save = vi.spyOn(api, "updateClient")
  const onLeave = vi.fn(async () => false)
  const { user, onReplaced } = open([MIHON], { initialId: 1, onLeave })
  const form = await dialog("請求先を編集")
  await user.type(form.getByLabelText("別名（1行に1つ）"), "\nミホン")
  await user.click(form.getByRole("button", { name: "保存" }))
  await waitFor(() => expect(onLeave).toHaveBeenCalledOnce())
  await waitFor(() => expect(form.getByRole("button", { name: "保存" })).toBeEnabled())
  expect(form.getByLabelText("別名（1行に1つ）")).toHaveValue("見本商事\nミホン")
  expect(save).not.toHaveBeenCalled()
  expect(onReplaced).not.toHaveBeenCalled()
})

test("登録後の一覧の更新に失敗しても、登録した会社を示して二重に登録させない", async () => {
  const create = vi
    .spyOn(api, "createClient")
    .mockImplementation(async (input) => ({ ...input, id: 3, revision: 1 }))
  const onReplaced = vi.fn(async () => {
    throw new ApiError("サーバーに接続できません。", 0)
  })
  const { user } = open([MIHON], { onReplaced })
  await user.click((await dialog("請求先の設定")).getByRole("button", { name: "請求先を追加" }))
  const form = await dialog("請求先を追加")
  await user.type(form.getByLabelText("会社名"), "架空商事株式会社")
  await user.click(form.getByRole("button", { name: "保存" }))
  const list = await dialog("請求先の設定")
  expect(list.getByRole("button", { name: "編集（架空商事株式会社）" })).toBeInTheDocument()
  expect(list.getByRole("button", { name: "編集（株式会社見本商事）" })).toBeInTheDocument()
  expect(await screen.findByText("サーバーに接続できません。")).toBeInTheDocument()
  expect(create).toHaveBeenCalledOnce()
})

test("依頼人名の全角カナを、全銀ファイルで使える文字だけに置き換える", () => {
  const draft = draftOf(MIHON, false)
  const kana = (name_kana: string) =>
    tidy({ ...draft, sender: { ...draft.sender, name_kana } }).sender.name_kana
  expect(kana("カ）サービス　ジャパンabc")).toBe("ｶ)ｻ-ﾋﾞｽ ｼﾞﾔﾊﾟﾝABC")
  expect(kana(" ｶ)ｳﾞｫｰｸ ")).toBe("ｶ)ｳﾞｵ-ｸ")
  // 読み方は補わず、使えない文字はサーバーの検査に任せる。
  expect(kana("株式会社みほん")).toBe("株式会社みほん")
})
