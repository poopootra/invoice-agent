import type { Client, Customer, CustomerPreview, Invoice } from "@invoice/schemas"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, test, vi } from "vitest"

import type { ClientDialogProps } from "@/components/clients-dialog"
import { ConfirmProvider } from "@/components/confirm"
import { CustomersDialog } from "@/components/customers-dialog"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { api, ApiError } from "@/lib/api"

import { approve, dialog, noDialog, openDesk, startServer, statuses } from "./desk"

const HEADER = "顧客ID,顧客名,銀行コード,支店コード,口座種別,口座番号,口座名義カナ"
const CSV = `${HEADER}\nC-001,株式会社サンプル,0000,012,普通,0012345,ｶ)ﾍﾝｺｳｺﾞ\n`
const CSV_LABEL = "顧客マスターのCSV"

const MIHON: Client = {
  id: 1,
  name: "株式会社見本商事",
  aliases: [],
  sender: null,
  revision: 1,
}
const KAKUU: Client = { ...MIHON, id: 2, name: "架空商事株式会社" }
const PREVIEW: CustomerPreview = {
  version: 8,
  previous: 2,
  count: 1,
  matched: 3,
  alerts: 1,
  reset: 1,
}

afterEach(() => vi.restoreAllMocks())

function customer(name: string): Customer {
  return {
    customer_id: "C-001",
    customer_name: name,
    bank_code: "0000",
    branch_code: "012",
    account_type: "1",
    account_number: "0012345",
    account_holder_kana: "ｶ)ｻﾝﾌﾟﾙ",
  }
}

function open(clients: Client[], props: Partial<ClientDialogProps> = {}) {
  const calls = {
    onLeave: vi.fn(async () => true),
    onReplaced: vi.fn(async () => {}),
    onClose: vi.fn(),
    onSettings: vi.fn<(clientId: number | null) => void>(),
  }
  render(
    <TooltipProvider>
      <ConfirmProvider>
        <CustomersDialog clients={clients} initialId={null} demo={false} {...calls} {...props} />
      </ConfirmProvider>
      <Toaster />
    </TooltipProvider>
  )
  return { ...calls, user: userEvent.setup() }
}

/** 会社ごとに、返答する順番をテストで決める。 */
function holdCustomers() {
  const waiting = new Map<number, (name: string) => void>()
  const load = vi.spyOn(api, "customers").mockImplementation(
    (id) =>
      new Promise((resolve) => {
        waiting.set(id, (name) => resolve({ customers: [customer(name)] }))
      })
  )
  return { load, respond: (id: number, name: string) => waiting.get(id)?.(name) }
}

test("置き換えの影響を確かめてから顧客マスターを更新し、確認済みを解除する", async () => {
  const server = await startServer()
  await approve(server)
  const { client_name } = await server.request<Invoice>("GET", "/api/invoices/1")
  const user = await openDesk()
  await user.click(screen.getByRole("button", { name: "顧客マスター" }))
  const master = await dialog("顧客マスター")
  await user.selectOptions(master.getByLabelText("請求先"), client_name ?? "")
  expect(await master.findByText("請求元の登録口座 2件")).toBeInTheDocument()
  expect(master.getByRole("link", { name: "ひな形を保存" })).toHaveAttribute(
    "href",
    "/api/customers/template"
  )

  await user.upload(master.getByLabelText(CSV_LABEL), new File(["列が違う"], "誤り.csv"))
  expect(await master.findByRole("alert")).toBeInTheDocument()
  await user.upload(master.getByLabelText(CSV_LABEL), new File([CSV], "顧客.csv"))
  const change = await dialog("顧客マスターを更新")
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(client_name ?? "")
  const effects = within(change.getByRole("table", { name: "更新内容" }))
  expect(effects.getByText("2件 → 1件")).toBeInTheDocument()
  expect(effects.getByRole("row", { name: "確認を解除する請求書 1件" })).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "approved" })

  await user.click(change.getByRole("button", { name: "全件を置き換える" }))
  await noDialog()
  expect(await screen.findByText(/の顧客マスターを更新しました。/)).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "draft" })
  expect(screen.getByRole("radio", { name: "確認済み 0" })).toBeInTheDocument()
})

test("編集中に置き換えるときは、入力の破棄を確かめてから再照合した内容を開く", async () => {
  await startServer()
  const user = await openDesk("/invoices/2")
  expect(screen.getByText("顧客マスターと一致")).toBeInTheDocument()
  await user.type(screen.getByLabelText("請求番号"), "X")
  await user.click(screen.getByRole("button", { name: "顧客マスター" }))
  const master = await dialog("顧客マスター")
  await user.upload(master.getByLabelText(CSV_LABEL), new File([CSV], "顧客.csv"))
  const change = await dialog("顧客マスターを更新")
  await user.click(change.getByRole("button", { name: "全件を置き換える" }))
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "変更を破棄" })
  )
  await noDialog()
  expect(await screen.findByText("振込先を要確認")).toBeInTheDocument()
  expect(screen.getByLabelText("請求番号")).toHaveValue("M-0002")
})

test("会社を切り替えたら前の会社の口座を消し、遅れて届いた返答でも上書きしない", async () => {
  const { load, respond } = holdCustomers()
  const { user } = open([MIHON, KAKUU], { initialId: 1 })
  const master = await dialog("顧客マスター")
  const client = master.getByLabelText("請求先")
  expect(client).toHaveDisplayValue("株式会社見本商事")
  await user.selectOptions(client, "架空商事株式会社")
  respond(2, "架空商事の取引先")
  expect(await master.findByRole("cell", { name: "架空商事の取引先" })).toBeInTheDocument()
  await act(async () => respond(1, "見本商事の取引先"))
  expect(master.queryByText("見本商事の取引先")).not.toBeInTheDocument()
  expect(master.getByRole("cell", { name: "架空商事の取引先" })).toBeInTheDocument()

  await user.selectOptions(client, "株式会社見本商事")
  expect(master.queryByText("架空商事の取引先")).not.toBeInTheDocument()
  expect(master.getByText("請求元の口座を読み込んでいます…")).toBeInTheDocument()
  respond(1, "見本商事の取引先")
  expect(await master.findByRole("cell", { name: "見本商事の取引先" })).toBeInTheDocument()
  expect(load.mock.calls).toEqual([[1], [2], [1]])
})

test("読み込めなかった会社を未登録や読み込み中と示さず、切り替えた会社に失敗を残さない", async () => {
  vi.spyOn(api, "customers").mockImplementation(async (id) => {
    if (id === 1) throw new ApiError("サーバーに接続できません。", 0)
    return { customers: [] }
  })
  vi.spyOn(api, "previewCustomers").mockRejectedValue(new ApiError("CSVの列が違います。", 400))
  const { user } = open([MIHON, KAKUU], { initialId: 1 })
  const master = await dialog("顧客マスター")
  expect(await master.findByText("登録口座を読み込めませんでした")).toBeInTheDocument()
  expect(master.getByRole("alert")).toHaveTextContent("サーバーに接続できません。")
  await user.upload(master.getByLabelText(CSV_LABEL), new File([CSV], "顧客.csv"))
  expect(await master.findByText("CSVの列が違います。")).toBeInTheDocument()
  expect(master.getByText("登録口座を読み込めませんでした")).toBeInTheDocument()

  await user.selectOptions(master.getByLabelText("請求先"), "架空商事株式会社")
  expect(await master.findByText("登録口座がありません")).toBeInTheDocument()
  expect(master.queryByText("登録口座を読み込めませんでした")).not.toBeInTheDocument()
  expect(master.queryByRole("alert")).not.toBeInTheDocument()
})

test("影響を確かめた会社のCSVだけを、その会社名を示してから置き換える", async () => {
  vi.spyOn(api, "customers").mockResolvedValue({ customers: [customer("登録済みの取引先")] })
  let finish = () => {}
  const preview = vi.spyOn(api, "previewCustomers").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(PREVIEW)
      })
  )
  const replace = vi.spyOn(api, "replaceCustomers").mockResolvedValue(PREVIEW)
  const { user, onReplaced, onClose } = open([MIHON, KAKUU], { initialId: 2 })
  const master = await dialog("顧客マスター")
  await user.upload(master.getByLabelText(CSV_LABEL), new File([CSV], "顧客.csv"))
  // 影響を調べている間は、別の会社に切り替えられない。
  await waitFor(() => expect(preview).toHaveBeenCalledOnce())
  expect(master.getByLabelText("請求先")).toBeDisabled()
  finish()

  const change = await dialog("顧客マスターを更新")
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription("架空商事株式会社")
  expect(change.getByText(/^「架空商事株式会社」の全口座を/)).toBeInTheDocument()
  expect(replace).not.toHaveBeenCalled()
  await user.click(change.getByRole("button", { name: "全件を置き換える" }))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  const csv = preview.mock.calls[0]?.[0]
  expect(preview.mock.calls).toEqual([[csv, 2]])
  expect(replace.mock.calls).toEqual([[csv, 8, 2]])
  expect(onReplaced).toHaveBeenCalledOnce()
  expect(
    await screen.findByText(
      "「架空商事株式会社」の顧客マスターを更新しました。照合 3件、警告 1件、確認解除 1件"
    )
  ).toBeInTheDocument()
})

test("編集中の請求書を残すことを選んだら、顧客マスターを置き換えない", async () => {
  vi.spyOn(api, "customers").mockResolvedValue({ customers: [] })
  vi.spyOn(api, "previewCustomers").mockResolvedValue(PREVIEW)
  const replace = vi.spyOn(api, "replaceCustomers")
  const onLeave = vi.fn(async () => false)
  const { user, onClose } = open([MIHON], { onLeave })
  const master = await dialog("顧客マスター")
  await user.upload(master.getByLabelText(CSV_LABEL), new File([CSV], "顧客.csv"))
  const change = await dialog("顧客マスターを更新")
  const action = change.getByRole("button", { name: "全件を置き換える" })
  await user.click(action)
  await waitFor(() => expect(onLeave).toHaveBeenCalledOnce())
  await waitFor(() => expect(action).toBeEnabled())
  expect(replace).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

test("複数の会社から1社に決まるまで、口座の表示とCSVの読み込みを止める", async () => {
  const load = vi.spyOn(api, "customers").mockResolvedValue({ customers: [] })
  const { user, onSettings } = open([MIHON, KAKUU])
  const master = await dialog("顧客マスター")
  expect(master.getByLabelText("請求先")).toHaveDisplayValue("選択してください")
  expect(master.getByRole("button", { name: "CSVを読み込む" })).toBeDisabled()
  expect(load).not.toHaveBeenCalled()
  await user.selectOptions(master.getByLabelText("請求先"), "架空商事株式会社")
  expect(await master.findByText("登録口座がありません")).toBeInTheDocument()
  expect(master.getByRole("button", { name: "CSVを読み込む" })).toBeEnabled()
  expect(load.mock.calls).toEqual([[2]])
  // 設定も、開いた時ではなく、いま選んでいる会社から始める。
  await user.click(master.getByRole("button", { name: "請求先の設定" }))
  expect(onSettings.mock.calls).toEqual([[2]])
})

test("請求先がなければ、CSVを読み込ませずに設定へ案内する", async () => {
  const load = vi.spyOn(api, "customers")
  const { user, onSettings } = open([])
  const master = await dialog("顧客マスター")
  expect(master.getByText("請求先が登録されていません")).toBeInTheDocument()
  expect(master.queryByRole("button", { name: "CSVを読み込む" })).not.toBeInTheDocument()
  await user.click(master.getByRole("button", { name: "請求先を登録" }))
  expect(onSettings.mock.calls).toEqual([[null]])
  expect(load).not.toHaveBeenCalled()
})
