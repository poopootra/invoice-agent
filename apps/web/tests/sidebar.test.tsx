import { screen, waitFor, within } from "@testing-library/react"
import { expect, onTestFinished, test, vi } from "vitest"

import {
  addCompany,
  closeDialog,
  dialog,
  noDialog,
  openDesk,
  renderDesk,
  startServer,
} from "./desk"

const trigger = () => screen.getByRole("button", { name: "メニュー" })
const menu = () => within(screen.getByRole("navigation", { name: "メニュー" }))
const item = (name: string) => menu().getByRole("button", { name })

/** スマートフォンの幅にする。 */
function narrow() {
  const media = vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("(max-width: 780px)"),
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList
  )
  onTestFinished(() => media.mockRestore())
}

test("メニューは畳んでも同じ操作ができ、一覧と詳細で開き方を別に保つ", async () => {
  await startServer()
  const user = await openDesk()
  expect(trigger()).toHaveAttribute("aria-expanded", "true")
  expect(menu().getByRole("link", { name: "請求書一覧" })).toHaveAttribute("aria-current", "page")
  expect(
    menu()
      .getAllByRole("button")
      .map((button) => button.textContent)
  ).toEqual(["顧客マスター", "出力履歴", "設定"])

  // 詳細では、原本と入力欄を広く使えるよう畳んで始める。
  await user.click(screen.getByRole("link", { name: "有限会社みほん" }))
  await screen.findByRole("region", { name: "請求書詳細" })
  expect(trigger()).toHaveAttribute("aria-expanded", "false")
  expect(menu().getByRole("link", { name: "請求書一覧" })).not.toHaveAttribute("aria-current")
  await user.click(item("出力履歴"))
  await dialog("全銀出力履歴")
  await closeDialog(user)
  await waitFor(() => expect(item("出力履歴")).toHaveFocus())
  await user.click(trigger())
  expect(trigger()).toHaveAttribute("aria-expanded", "true")

  await user.click(menu().getByRole("link", { name: "請求書一覧" }))
  await screen.findByRole("table", { name: "請求書一覧" })
  await user.click(trigger())
  expect(trigger()).toHaveAttribute("aria-expanded", "false")
  await user.click(screen.getByRole("link", { name: "有限会社みほん" }))
  await screen.findByRole("region", { name: "請求書詳細" })
  expect(trigger()).toHaveAttribute("aria-expanded", "true")
})

test("詳細からメニューを使っても、保存していない入力を失わない", async () => {
  await startServer()
  const user = await openDesk("/invoices/2")
  const number = screen.getByLabelText("請求番号")
  await user.type(number, "-改")
  for (const [name, title] of [
    ["出力履歴", "全銀出力履歴"],
    ["設定", "請求先を編集"],
    ["顧客マスター", "顧客マスター"],
  ] as const) {
    await user.click(item(name))
    await dialog(title)
    await closeDialog(user)
    expect(number).toHaveValue("M-0002-改")
    expect(screen.getByText("未保存")).toBeInTheDocument()
  }
  await user.click(menu().getByRole("link", { name: "請求書一覧" }))
  const question = within(await screen.findByRole("alertdialog"))
  expect(question.getByText("保存していない変更を破棄しますか？")).toBeInTheDocument()
  await user.click(question.getByRole("button", { name: "キャンセル" }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
  expect(window.location.pathname).toBe("/invoices/2")
  expect(number).toHaveValue("M-0002-改")
})

test("狭い画面では引き出しから選び、閉じ終えてからダイアログへ進む", async () => {
  narrow()
  await startServer()
  const user = await openDesk()
  expect(screen.queryByRole("navigation", { name: "メニュー" })).not.toBeInTheDocument()
  expect(trigger()).toHaveAttribute("aria-expanded", "false")

  await user.click(trigger())
  const drawer = await dialog("メニュー")
  await user.click(drawer.getByRole("button", { name: "出力履歴" }))
  await dialog("全銀出力履歴")
  expect(screen.getAllByRole("dialog")).toHaveLength(1)
  await closeDialog(user)
  await waitFor(() => expect(trigger()).toHaveFocus())

  // 何も選ばずに閉じた時は、開いたボタンへ戻るだけにする。
  await user.click(trigger())
  await dialog("メニュー")
  await user.keyboard("{Escape}")
  await noDialog()
  await waitFor(() => expect(trigger()).toHaveFocus())
})

test("狭い画面で引き出しを開いたまま戻ると、引き出しも閉じる", async () => {
  narrow()
  await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("link", { name: "有限会社みほん" }))
  await screen.findByRole("region", { name: "請求書詳細" })
  await user.click(trigger())
  await dialog("メニュー")
  window.history.back()
  await noDialog()
  expect(await screen.findByRole("table", { name: "請求書一覧" })).toBeInTheDocument()
})

test("請求先を読み込むまで、登録がないものとして設定やマスターを開かせない", async () => {
  const server = await startServer()
  server.breakNext("/api/invoices")
  const user = renderDesk("/")
  await screen.findByText("請求書を読み込めませんでした")
  expect(item("設定")).toBeDisabled()
  expect(item("顧客マスター")).toBeDisabled()
  expect(item("出力履歴")).toBeEnabled()
  await user.click(screen.getByRole("button", { name: "一覧を更新" }))
  await screen.findByRole("table", { name: "請求書一覧" })
  expect(item("設定")).toBeEnabled()
  expect(item("顧客マスター")).toBeEnabled()
})

test("設定と顧客マスターは見ている会社から始め、切り替えた会社を引き継ぐ", async () => {
  const server = await startServer()
  const company = await addCompany(server)
  const user = await openDesk()
  await user.selectOptions(screen.getByLabelText("請求先で絞り込む"), `${company.name}（1件）`)
  await user.click(item("設定"))
  await dialog("請求先を編集")
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(company.name)
  await closeDialog(user)

  // 開いている請求書の会社を、絞り込みより優先する。
  await user.selectOptions(screen.getByLabelText("請求先で絞り込む"), "すべての請求先")
  await user.click(screen.getByRole("link", { name: "株式会社サンプル" }))
  await screen.findByRole("region", { name: "請求書詳細" })
  await user.click(item("顧客マスター"))
  const master = await dialog("顧客マスター")
  expect(master.getByLabelText("請求先")).toHaveDisplayValue("架空商事株式会社")
  await user.selectOptions(master.getByLabelText("請求先"), company.name)
  await user.click(master.getByRole("button", { name: "請求先の設定" }))
  await dialog("請求先を編集")
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(company.name)
})
