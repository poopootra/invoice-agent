import type { Invoice } from "@invoice/schemas"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import type { UserEvent } from "@testing-library/user-event"
import { afterEach, expect, onTestFinished, test, vi } from "vitest"

import {
  addCompany,
  approve,
  closeDialog,
  dialog,
  exportBatch,
  listed,
  noDialog,
  openDesk,
  readdress,
  startServer,
  statuses,
} from "./desk"

afterEach(() => sessionStorage.clear())

const invoice1 = "/api/invoices/1"

/** 状態のメニューを開き、選べる状態を返す。 */
async function openStatus(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: /^状態を変更/ }))
  const menu = within(await screen.findByRole("menu"))
  return (name: string) => menu.getByRole("menuitemradio", { name: new RegExp(`^${name}`) })
}

async function answer(user: UserEvent, button: string) {
  const question = await screen.findByRole("alertdialog")
  await user.click(within(question).getByRole("button", { name: button }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
}

/** 明細の1行目の数量を、確定しないまま書き換える。 */
async function typeQuantity(user: UserEvent, text: string) {
  const items = within(screen.getByRole("grid", { name: "請求明細" }))
  await user.click(items.getByRole("gridcell", { name: /1行目 数量/ }))
  await user.keyboard(`{Enter}${text}`)
  return items.getByRole("textbox", { name: "請求明細 1行目 数量" })
}

/** フッターの右端のボタンを押し、同じ場所で離す。押す間に別のボタンへ替わることがある。 */
async function press(user: UserEvent, name: string) {
  const button = screen.getByRole("button", { name })
  const footer = button.parentElement!
  await user.pointer({ keys: "[MouseLeft>]", target: button })
  await user.pointer({ keys: "[/MouseLeft]", target: footer.lastElementChild! })
}

test("1ページなら送りボタンを省き、原本情報から保存先を確認・コピーできる", async () => {
  const server = await startServer()
  const user = await openDesk("/invoices/1")
  const { source_path: path } = await server.request<Invoice>("GET", invoice1)
  expect(path).toBeTruthy()
  expect(screen.queryByText(path!)).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "前ページ" })).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "次ページ" })).not.toBeInTheDocument()
  const trigger = screen.getByRole("button", { name: "原本情報・AI 請求書1.pdf" })
  await user.click(trigger)
  const info = await dialog("原本情報")
  expect(info.getByText(path!)).toBeInTheDocument()
  await user.click(info.getByRole("button", { name: "原本パスをコピー" }))
  expect(await navigator.clipboard.readText()).toBe(path)
  await user.keyboard("{Escape}")
  await noDialog()
  await waitFor(() => expect(trigger).toHaveFocus())
})

test("行から詳細を開き、修正した内容を確認済みにできる", async () => {
  const server = await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("cell", { name: "TEST-0007" }))
  expect(await screen.findByRole("heading", { name: "株式会社サンプル" })).toHaveFocus()
  expect(window.location.pathname).toBe("/invoices/1")
  expect(document.title).toBe("株式会社サンプル | 請求書デスク")
  expect(screen.getByAltText("請求書1.pdf の 1 ページ目")).toHaveAttribute(
    "src",
    "/api/invoices/1/pages/1?ledger=demo"
  )
  expect(screen.getByText("顧客マスターと一致")).toBeInTheDocument()

  // 振込額がないため、確認を完了する前に入力欄へ案内する。
  await user.click(screen.getByRole("button", { name: "確認を完了" }))
  const blocked = await dialog("請求書の確認")
  await blocked.findByText("以下を修正してから確認を完了してください。")
  await user.click(blocked.getByRole("button", { name: "振込先を確認" }))
  await noDialog()
  const amount = screen.getByLabelText("実際の振込額（円）")
  expect(amount).toHaveFocus()

  // 全角と桁区切りを受け付け、差額はサーバーの計算を表示する。
  await user.type(amount, "１３,０００")
  expect(await screen.findByText("−¥200")).toBeInTheDocument()
  expect(screen.getByText("未保存")).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "確認を完了" }))
  const reason = await dialog("請求書の確認")
  expect(await reason.findByText(/差額の理由をメモに入力してください。/)).toBeInTheDocument()
  await user.click(reason.getByRole("button", { name: "振込先を確認" }))
  await noDialog()
  const memo = screen.getByLabelText("メモ・差額の理由")
  expect(memo).toHaveFocus()
  await user.type(memo, "振込手数料を差し引く")

  await user.click(screen.getByRole("button", { name: "確認を完了" }))
  const review = await dialog("請求書の確認")
  const table = await review.findByRole("table", { name: "確認する内容" })
  expect(within(table).getByText("架空商事株式会社")).toBeInTheDocument()
  expect(within(table).getByText("¥13,000")).toBeInTheDocument()
  expect(within(table).getByText("振込手数料を差し引く")).toBeInTheDocument()
  const complete = review.getByRole("button", { name: "確認済みにする" })
  expect(complete).toBeDisabled()
  await user.click(review.getByRole("checkbox", { name: "原本、登録口座、振込額を確認しました" }))
  await user.click(complete)
  await noDialog()
  // キーボードでも、続けて次へ進める。
  const next = screen.getByRole("button", { name: "次の要確認へ" })
  await waitFor(() => expect(next).toHaveFocus())

  expect(await server.request<Invoice>("GET", invoice1)).toMatchObject({
    status: "approved",
    amount: 13000,
    memo: "振込手数料を差し引く",
    data: { total: 13200 },
  })
  expect(screen.queryByText("未保存")).not.toBeInTheDocument()
  await user.keyboard("{Enter}")
  expect(await screen.findByRole("heading", { name: "見知らぬ商店" })).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "approved", 2: "draft", 3: "draft" })
})

test("日付は年から入力し、存在しない日付は保存できず、元の値に戻すと未保存は消える", async () => {
  const server = await startServer()
  const user = await openDesk("/invoices/1")
  const date = screen.getByLabelText("発行日")
  expect(date).toHaveValue("2028/02/01")
  await user.clear(date)
  await user.type(date, "2028/02/30")
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  expect(date).toBeInvalid()
  expect(server.sent.some((line) => line.startsWith("PUT"))).toBe(false)
  await user.clear(date)
  await user.type(date, "20280201")
  await user.tab()
  expect(date).toHaveValue("2028/02/01")
  expect(screen.queryByText("未保存")).not.toBeInTheDocument()
  await user.clear(date)
  await user.type(date, "2028-02-03")
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  await screen.findByText("下書きを保存しました。")
  expect((await server.request<Invoice>("GET", invoice1)).data.issued_on).toBe("2028-02-03")
})

test("支払期限は不正な文字列を見出しに出さず、日本語カレンダーで訂正できる", async () => {
  await startServer()
  const user = await openDesk("/invoices/1")
  const due = screen.getByLabelText("支払期限")
  await user.clear(due)
  await user.type(due, "2026/99/99")
  expect(due).toBeInvalid()
  expect(screen.queryByText("2026/99/99")).not.toBeInTheDocument()
  expect(screen.getByText("顧客マスターと一致")).toBeInTheDocument()
  await user.clear(due)
  await user.type(due, "20280228")
  const pick = screen.getByRole("button", { name: "支払期限をカレンダーで選択" })
  await user.click(pick)
  const calendar = await dialog("支払期限を選択")
  expect(calendar.getByRole("button", { name: "前の月へ" })).toBeInTheDocument()
  await user.click(calendar.getByRole("button", { name: /2028年2月29日/ }))
  await noDialog()
  expect(due).toHaveValue("2028/02/29")
  expect(due).toBeValid()
  await waitFor(() => expect(pick).toHaveFocus())
})

test("確認中は振込額を常に参照でき、元に戻した口座を再確認してから離脱できる", async () => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk("/invoices/1")
  const transfer = screen.getByLabelText("振込額の確認")
  expect(transfer).toHaveTextContent("¥13,200")
  await user.click(screen.getByRole("tab", { name: "振込先" }))
  const account = screen.getByLabelText("口座番号")
  await user.clear(account)
  await user.type(account, "0077777")
  expect(screen.queryByText("顧客マスターと一致")).not.toBeInTheDocument()
  await screen.findByText("振込先を要確認")
  expect(account).toHaveFocus()
  await user.clear(account)
  await user.type(account, "0012345")
  await screen.findByText("顧客マスターと一致")
  expect(screen.queryByText("未保存")).not.toBeInTheDocument()
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  expect(await screen.findByRole("table", { name: "請求書一覧" })).toBeInTheDocument()
})

test("保存していない入力は、確認するまで破棄されない", async () => {
  await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("link", { name: "有限会社みほん" }))
  const number = await screen.findByLabelText("請求番号")
  await user.type(number, "-改")

  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  const question = within(await screen.findByRole("alertdialog"))
  expect(question.getByText("保存していない変更を破棄しますか？")).toBeInTheDocument()
  await user.click(question.getByRole("button", { name: "キャンセル" }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
  expect(number).toHaveValue("M-0002-改")

  // ブラウザの「戻る」でも、URLと入力を保ったまま尋ねる。
  window.history.back()
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "キャンセル" })
  )
  expect(window.location.pathname).toBe("/invoices/2")
  expect(screen.getByLabelText("請求番号")).toHaveValue("M-0002-改")
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false)

  window.history.back()
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "変更を破棄" })
  )
  await screen.findByRole("table", { name: "請求書一覧" })
  expect(window.location.pathname).toBe("/")
  expect(screen.getByRole("cell", { name: "M-0002" })).toBeInTheDocument()
  expect(screen.getByRole("link", { name: "有限会社みほん" })).toHaveFocus()
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true)
})

test("明細の削除確認中に戻った場合、次の画面に確認ダイアログを残さない", async () => {
  await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("link", { name: "株式会社サンプル" }))
  await user.click(await screen.findByRole("tab", { name: "明細・税 2" }))
  await user.click(screen.getByRole("button", { name: "請求明細 1行目 削除" }))
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("1行目を削除")

  window.history.back()
  await screen.findByRole("table", { name: "請求書一覧" })
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
  expect(window.location.pathname).toBe("/")
})

test("絞り込んだ順に前後の請求書へ移り、戻る・進むとURLが一致する", async () => {
  const server = await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("radio", { name: "要確認 3" }))
  await user.click(screen.getByRole("link", { name: "見知らぬ商店" }))
  const nav = within(await screen.findByRole("navigation", { name: "請求書の移動" }))
  expect(nav.getByText("1 / 3")).toBeInTheDocument()
  expect(nav.getByRole("button", { name: "前の請求書" })).toBeDisabled()

  await user.click(screen.getByRole("button", { name: "ページ全体を表示" }))
  // 途中で確認済みになっても、開いた時の並びを保つ。
  await approve(server, 2)
  await user.click(nav.getByRole("button", { name: "次の請求書" }))
  await screen.findByRole("heading", { name: "有限会社みほん" })
  expect(window.location.pathname).toBe("/invoices/2")
  expect(screen.getByText("2 / 3")).toBeInTheDocument()
  expect(screen.getByRole("button", { name: "ページ全体を表示" })).toHaveAttribute(
    "aria-pressed",
    "true"
  )

  window.history.back()
  await screen.findByRole("heading", { name: "見知らぬ商店" })
  window.history.forward()
  await screen.findByRole("heading", { name: "有限会社みほん" })

  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await waitFor(() => expect(listed()).toEqual(["見知らぬ商店", "株式会社サンプル"]))
})

test("URLを直接開ける。存在しない番号は一覧に戻す", async () => {
  await startServer()
  await openDesk("/invoices/2")
  expect(screen.getByRole("heading", { name: "有限会社みほん" })).toBeInTheDocument()

  window.history.pushState(null, "", "/invoices/99")
  window.dispatchEvent(new PopStateEvent("popstate"))
  expect(await screen.findByText("指定された請求書が見つかりません。")).toBeInTheDocument()
  await screen.findByRole("table", { name: "請求書一覧" })
  expect(window.location.pathname).toBe("/")
})

test("明細の行を追加・削除し、合計と相違の案内がサーバーの照合に従う", async () => {
  const server = await startServer()
  const user = await openDesk("/invoices/1")
  await user.click(screen.getByRole("tab", { name: "明細・税 2" }))
  const totals = screen.getByRole("status", { name: "金額の照合" })
  expect(totals).toHaveTextContent("明細の記載額合計¥12,000")

  const items = within(screen.getByRole("grid", { name: "請求明細" }))
  const cell = (name: string) => items.getByRole("gridcell", { name: new RegExp(name) })
  expect(items.queryByRole("columnheader", { name: "ページ" })).not.toBeInTheDocument()
  expect(items.queryByRole("button", { name: /原本 1ページ/ })).not.toBeInTheDocument()
  expect(items.getAllByRole("gridcell", { name: /利用日・対象期間/ })).toHaveLength(2)
  await user.dblClick(cell("1行目 利用日・対象期間"))
  const period = items.getByRole("textbox", { name: "請求明細 1行目 利用日・対象期間" })
  await user.clear(period)
  await user.type(period, "2026年11月1日〜11月30日 サービス稼働分")
  expect(totals).toHaveTextContent("明細の記載額合計¥12,000")
  await user.click(screen.getByRole("button", { name: "請求明細の行を追加" }))
  const description = items.getByRole("textbox", { name: "請求明細 3行目 品目・内容" })
  expect(description).toHaveFocus()
  await user.type(description, "立替交通費{Enter}")
  expect(totals).toHaveTextContent("税率別の対象額合計¥12,000")
  expect(totals).toHaveTextContent("税率別の消費税合計¥1,200")
  await waitFor(() => expect(totals).toHaveTextContent("3行目が未入力"))
  await user.click(cell("3行目 金額"))
  await user.keyboard("500{Enter}")
  await waitFor(() => expect(totals).toHaveTextContent("明細の記載額合計¥12,500"))
  expect(screen.getByText(/明細の合計と請求書の金額が異なります。/)).toBeInTheDocument()

  await user.click(items.getByRole("button", { name: "請求明細 3行目 削除" }))
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "削除" })
  )
  await waitFor(() => expect(totals).toHaveTextContent("明細の記載額合計¥12,000"))
  // 確定する前に保存しても、入力した内容を含める。
  await user.dblClick(cell("2行目 利用日・対象期間"))
  await user.keyboard("12月分")
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  expect(await screen.findByText("下書きを保存しました。")).toBeInTheDocument()
  const saved = await server.request<Invoice>("GET", invoice1)
  expect(saved.data.items).toHaveLength(2)
  expect(saved.data.items).toMatchObject([
    { period: "2026年11月1日〜11月30日 サービス稼働分" },
    { period: "12月分" },
  ])
})

test("明細に値にできない入力だけが残っていても、離れる前に尋ねる", async () => {
  await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("link", { name: "株式会社サンプル" }))
  await user.click(await screen.findByRole("tab", { name: "明細・税 2" }))
  const items = within(screen.getByRole("grid", { name: "請求明細" }))
  await user.dblClick(items.getByRole("gridcell", { name: /1行目 金額/ }))
  await user.keyboard("12000円")

  window.history.back()
  await answer(user, "キャンセル")
  expect(window.location.pathname).toBe("/invoices/1")
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await answer(user, "キャンセル")
  const amount = items.getByRole("textbox", { name: "請求明細 1行目 金額" })
  expect(amount).toHaveValue("12000円")
  expect(items.getByRole("gridcell", { name: /1行目 金額/ })).toContainElement(amount)
  expect(screen.getByText("1行目 金額：整数で入力してください。")).toBeInTheDocument()
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false)

  // 取り消して変更がなくなれば、尋ねずに戻る。
  await user.click(amount)
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByText("未保存")).not.toBeInTheDocument())
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await screen.findByRole("table", { name: "請求書一覧" })
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
})

test.each([
  ["次の要確認へ", "すべて 3"],
  ["一覧に戻る", "確認済み 1"],
])("確認済みの明細に値にできない入力がある間は、「%s」で離れない", async (name, filter) => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk()
  await user.click(screen.getByRole("radio", { name: filter }))
  await user.click(screen.getByRole("link", { name: "株式会社サンプル" }))
  await user.click(await screen.findByRole("tab", { name: "明細・税 2" }))
  const quantity = await typeQuantity(user, "12円")

  const sent = [...server.sent]
  await user.click(screen.getByRole("button", { name }))
  // 次の請求書も一覧も読み込まず、直す場所を示す。
  expect(server.sent).toEqual(sent)
  expect(quantity).toHaveValue("12円")
  expect(quantity).toHaveAccessibleDescription("1行目 数量：数値で入力してください。")

  // 画面上部の「一覧に戻る」からは、破棄を選んだ時だけ戻れる。
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await answer(user, "キャンセル")
  expect(quantity).toHaveValue("12円")
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await answer(user, "変更を破棄")
  await screen.findByRole("table", { name: "請求書一覧" })
  expect(await server.request<Invoice>("GET", invoice1)).toMatchObject({
    status: "approved",
    data: { items: [{ quantity: 1 }, { quantity: 2 }] },
  })
})

test("押す間に入力が確定してボタンが替わっても、替わった先の操作は始めない", async () => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk("/invoices/1")
  await user.click(screen.getByRole("tab", { name: "明細・税 2" }))
  const quantity = (value: string) =>
    screen.getByRole("gridcell", { name: `請求明細 1行目 数量 ${value}` })
  await typeQuantity(user, "42")
  await press(user, "次の要確認へ")
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(quantity("42")).toBeInTheDocument()
  expect(screen.getByText("未保存")).toBeInTheDocument()
  expect(screen.getByRole("button", { name: "確認を完了" })).toBeInTheDocument()
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await answer(user, "キャンセル")
  expect(quantity("42")).toBeInTheDocument()

  // 元の値に戻して「確認を完了」を押した時も、次の請求書へは移らない。
  await typeQuantity(user, "1")
  await press(user, "確認を完了")
  expect(server.sent).not.toContain("GET /api/invoices/3")
  expect(quantity("1")).toBeInTheDocument()
  expect(screen.queryByText("未保存")).not.toBeInTheDocument()
  await press(user, "次の要確認へ")
  expect(await screen.findByRole("heading", { name: "見知らぬ商店" })).toBeInTheDocument()
})

test("値にできない入力がある間は、状態のメニューからも進めず、入力を残す", async () => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk("/invoices/1")
  const report = vi.spyOn(HTMLFormElement.prototype, "reportValidity")
  onTestFinished(() => report.mockRestore())

  const total = screen.getByLabelText("請求額（税込）")
  await user.clear(total)
  await user.type(total, "13200円")
  await user.click((await openStatus(user))("要確認"))
  await waitFor(() => expect(report).toHaveLastReturnedWith(false))
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
  expect(total).toHaveValue("13200円")
  await user.clear(total)
  await user.type(total, "13200")

  // 表の外を押して入力欄を離れてから、キーボードで選んだ時も同じ。
  await user.click(screen.getByRole("tab", { name: "明細・税 2" }))
  const quantity = await typeQuantity(user, "12円")
  await user.click(screen.getByRole("status", { name: "金額の照合" }))
  screen.getByRole("button", { name: /^状態を変更/ }).focus()
  await user.keyboard("{Enter}")
  await screen.findByRole("menu")
  report.mockClear()
  await user.keyboard("{End}{Enter}")
  await waitFor(() => expect(report).toHaveLastReturnedWith(false))
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
  expect(quantity).toHaveValue("12円")
  expect(server.sent.filter((line) => /^(PUT|POST .*status)/.test(line))).toEqual([])
  expect(await statuses(server)).toMatchObject({ 1: "approved" })
})

test("数値にできない入力は、直すまで保存もタブの切り替えもできない", async () => {
  const server = await startServer()
  const user = await openDesk("/invoices/1")
  const total = screen.getByLabelText("請求額（税込）")
  await user.clear(total)
  await user.type(total, "13200円")
  expect(screen.getByText("整数で入力してください。")).toBeInTheDocument()
  await user.click(screen.getByRole("tab", { name: "振込先" }))
  expect(screen.getByRole("tab", { name: "基本情報" })).toHaveAttribute("aria-selected", "true")
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  expect(server.sent.filter((line) => line.startsWith("PUT"))).toEqual([])

  await user.clear(total)
  await user.type(total, "13200")
  await user.click(screen.getByRole("tab", { name: "振込先" }))
  expect(screen.getByLabelText("実際の振込額（円）")).toBeInTheDocument()
})

test("入力の照合に失敗したときは以前の差額や口座の一致を表示しない", async () => {
  await startServer()
  const user = await openDesk("/invoices/1")
  await user.click(screen.getByRole("tab", { name: "振込先" }))
  const amount = screen.getByLabelText("実際の振込額（円）")
  await user.type(amount, "13000")
  expect(await screen.findByText("−¥200")).toBeInTheDocument()
  await user.clear(amount)
  await user.type(amount, "0")
  expect(await screen.findByText("入力内容を照合できません")).toBeInTheDocument()
  expect(screen.getByText("未照合")).toBeInTheDocument()
  expect(screen.queryByText("−¥200")).not.toBeInTheDocument()
  expect(screen.queryByText("顧客マスターと一致")).not.toBeInTheDocument()
  await user.clear(amount)
  await user.type(amount, "13200")
  expect(await screen.findByText("¥0")).toBeInTheDocument()
  expect(screen.getByText("顧客マスターと一致")).toBeInTheDocument()
})

test("別の操作で変更された請求書は上書きせず、入力も失わない", async () => {
  const server = await startServer()
  const user = await openDesk("/invoices/1")
  await user.type(screen.getByLabelText("請求番号"), "-B")
  await approve(server)
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  expect(await screen.findByText(/他の画面で変更されています。/)).toBeInTheDocument()
  expect(screen.getByLabelText("請求番号")).toHaveValue("TEST-0007-B")
  expect(await statuses(server)).toMatchObject({ 1: "approved" })
})

test("確認済みを要確認に戻す前に、出力対象から外れることを確かめる", async () => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk("/invoices/1")
  expect(screen.queryByRole("button", { name: "確認を完了" })).not.toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "要確認に戻す" }))
  expect(await screen.findByRole("alertdialog")).toHaveTextContent(
    "全銀出力するには、もう一度確認を完了してください。"
  )
  expect(await statuses(server)).toMatchObject({ 1: "approved" })
  await answer(user, "要確認に戻す")
  expect(await screen.findByText("要確認に戻しました。")).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "draft" })
})

test("出力済みは閲覧だけにし、値の選択と原本の確認は続けられる", async () => {
  const server = await startServer()
  await approve(server)
  await exportBatch(server, [1])
  const user = await openDesk("/invoices/1")
  expect(screen.getByText(/出力済みのため編集できません。/)).toBeInTheDocument()
  expect(screen.getByText(/出力 #1/)).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "下書き保存" })).not.toBeInTheDocument()
  expect(screen.getByLabelText("請求額（税込）")).toHaveAttribute("readonly")
  await user.click(screen.getByRole("tab", { name: "明細・税 2" }))
  expect(screen.queryByRole("button", { name: /行を追加/ })).not.toBeInTheDocument()

  const original = screen.getByRole("button", { name: "原本情報・AI 請求書1.pdf" })
  await user.click(original)
  await user.click(screen.getByRole("button", { name: "保存済みJSON" }))
  const data = await dialog("構造化データ（JSON）")
  expect(JSON.parse(data.getByLabelText("構造化データ").textContent ?? "")).toMatchObject({
    invoice_number: "TEST-0007",
  })
  await closeDialog(user)
  await waitFor(() => expect(original).toHaveFocus())
})

test("原本のページと倍率を切り替えられる", async () => {
  await startServer()
  const user = await openDesk("/invoices/2")
  const viewer = within(screen.getByRole("region", { name: "原本" }))
  expect(viewer.getByText("1 / 2")).toBeInTheDocument()
  await user.click(viewer.getByRole("button", { name: "次ページ" }))
  expect(viewer.getByAltText("請求書2.pdf の 2 ページ目")).toHaveAttribute(
    "src",
    "/api/invoices/2/pages/2?ledger=demo"
  )
  expect(viewer.getByRole("button", { name: "次ページ" })).toBeDisabled()
  await user.click(viewer.getByRole("button", { name: "拡大" }))
  expect(viewer.getByText("125%")).toBeInTheDocument()
  await user.click(viewer.getByText("125%"))
  expect(viewer.getByText("100%")).toBeInTheDocument()
})

test("手動倍率を前後移動と一覧経由の再表示でも維持する", async () => {
  await startServer()
  const user = await openDesk("/invoices/2")
  await user.click(screen.getByRole("button", { name: "拡大" }))
  await user.click(screen.getByRole("button", { name: "次の請求書" }))
  await screen.findByRole("heading", { name: "株式会社サンプル" })
  expect(screen.getByRole("button", { name: /表示倍率 125%/ })).toBeInTheDocument()
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await user.click(await screen.findByRole("link", { name: "有限会社みほん" }))
  await screen.findByRole("heading", { name: "有限会社みほん" })
  expect(screen.getByRole("button", { name: /表示倍率 125%/ })).toBeInTheDocument()
})

test("原本と入力欄は同じ幅で始まり、タブを切り替えても比率を変えない", async () => {
  await startServer()
  const user = await openDesk("/invoices/1")
  const ratio = () =>
    ["原本", "確認・編集"].map(
      (name) =>
        screen.getByRole("region", { name }).closest<HTMLElement>("[data-panel]")?.style.flexGrow
    )
  const [half] = ratio()
  expect(Number(half)).toBeGreaterThan(0)
  expect(ratio()).toEqual([half, half])
  for (const name of [/^明細・税/, "振込先", "基本情報"]) {
    await user.click(screen.getByRole("tab", { name }))
    expect(ratio()).toEqual([half, half])
  }
  expect(screen.getByRole("separator", { name: "原本と入力欄の境界" })).toHaveAttribute(
    "tabindex",
    "0"
  )
})

test("原本をつかんで動かせる。動かした後は拡大せず、クリックだけで拡大する", async () => {
  await startServer()
  const user = await openDesk("/invoices/1")
  const canvas = screen.getByRole("region", { name: "請求書ページ" })
  const page = screen.getByAltText("請求書1.pdf の 1 ページ目")
  fireEvent.load(page)
  const at = (clientX: number, clientY: number) => ({ target: page, coords: { clientX, clientY } })
  const zoom = (percent: number) =>
    screen.getByRole("button", { name: `表示倍率 ${percent}%。幅に合わせる` })
  expect(canvas).toHaveClass("cursor-grab")

  await user.pointer([{ keys: "[MouseLeft>]", ...at(100, 100) }, at(60, 40)])
  expect(canvas).toHaveClass("cursor-grabbing")
  expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([40, 60])
  await user.pointer([at(50, 45), { keys: "[/MouseLeft]", ...at(50, 45) }])
  expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([50, 55])
  expect(canvas).toHaveClass("cursor-grab")
  expect(zoom(100)).toBeInTheDocument()
  // ボタンを離した後の移動では動かない。
  await user.pointer(at(200, 200))
  expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([50, 55])

  // 押す間の手ぶれは、動かしたことにしない。
  await user.pointer([
    { keys: "[MouseLeft>]", ...at(100, 100) },
    at(102, 101),
    { keys: "[/MouseLeft]", ...at(102, 101) },
  ])
  expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([50, 55])
  expect(zoom(175)).toBeInTheDocument()

  // 指での操作は、ブラウザのスクロールと拡大に任せる。
  await user.pointer([
    { keys: "[TouchA>]", ...at(100, 100) },
    { pointerName: "TouchA", ...at(20, 20) },
  ])
  expect(canvas).not.toHaveClass("cursor-grabbing")
  expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([50, 55])
})

test("請求先を訂正すると前の会社での一致を消し、選んだ会社の顧客マスターで照合し直す", async () => {
  const server = await startServer()
  const company = await addCompany(server)
  const user = await openDesk("/invoices/1")
  expect(screen.getByText("顧客マスターと一致")).toBeInTheDocument()
  const field = screen.getByLabelText("請求先")
  expect(field).toHaveDisplayValue("架空商事株式会社")

  await user.selectOptions(field, company.name)
  expect(screen.queryByText("顧客マスターと一致")).not.toBeInTheDocument()
  expect(screen.getByText("照合中")).toBeInTheDocument()
  // 口座が架空商事のマスターにあっても、見本商事のマスターになければ一致としない。
  expect(await screen.findByText("振込先を要確認")).toBeInTheDocument()
  expect(field).toHaveAccessibleDescription("取り込み時の宛名　架空商事株式会社")
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  await screen.findByText("下書きを保存しました。")
  expect(await server.request<Invoice>("GET", invoice1)).toMatchObject({
    client_id: company.id,
    client_name: company.name,
    data: { recipient: company.name },
    extracted: { recipient: "架空商事株式会社" },
  })

  await user.selectOptions(field, "架空商事株式会社")
  expect(await screen.findByText("顧客マスターと一致")).toBeInTheDocument()
})

test("未分類の請求書は理由を示し、会社を選ぶまで確認を完了できない", async () => {
  const server = await startServer()
  await readdress(server, 1, "どこかの会社 御中")
  const user = await openDesk("/invoices/1")
  const notice = screen.getByText("請求先が未分類です").closest('[data-slot="alert"]')
  expect(notice).toHaveTextContent("「どこかの会社 御中」は、登録済みの会社にありません。")
  expect(screen.queryByText("顧客マスターと一致")).not.toBeInTheDocument()
  const field = screen.getByLabelText("請求先")
  expect(field).toBeInvalid()
  expect(field).toHaveDisplayValue("未分類（支払う会社を選択）")

  await user.click(screen.getByRole("button", { name: "確認を完了" }))
  const review = await dialog("請求書の確認")
  expect(await review.findByText(/請求先が未登録です。/)).toBeInTheDocument()
  expect(review.queryByRole("button", { name: "確認済みにする" })).not.toBeInTheDocument()
  await user.click(review.getByRole("button", { name: "基本情報を確認" }))
  await noDialog()
  expect(field).toHaveFocus()
  await user.selectOptions(field, "架空商事株式会社")
  expect(await screen.findByText("顧客マスターと一致")).toBeInTheDocument()
  expect(screen.queryByText("請求先が未分類です")).not.toBeInTheDocument()

  // 登録がない会社は、詳細から設定へ進める。
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  await screen.findByText("下書きを保存しました。")
  expect(await server.request<Invoice>("GET", invoice1)).toMatchObject({
    client_name: "架空商事株式会社",
  })
})

test("宛名が複数の会社の別名に当てはまる時は、候補の会社を示して選ばせる", async () => {
  const server = await startServer()
  for (const name of ["東京商事株式会社", "大阪商事株式会社"]) {
    await server.request("POST", "/api/clients", { name, aliases: ["商事グループ"], sender: null })
  }
  await readdress(server, 1, "商事グループ")
  const user = await openDesk("/invoices/1")
  const notice = screen.getByText("請求先が未分類です").closest('[data-slot="alert"]')
  expect(notice).toHaveTextContent("東京商事株式会社、大阪商事株式会社")
  await user.click(screen.getByRole("button", { name: "請求先の設定を開く" }))
  const settings = await dialog("請求先の設定")
  expect(settings.getByRole("row", { name: /大阪商事株式会社/ })).toBeInTheDocument()
  await closeDialog(user)
  expect(screen.getByLabelText("請求先")).toHaveDisplayValue("未分類（支払う会社を選択）")
})

test("出力済みは要確認へ戻すと修正でき、作成済みのファイルへの注意と履歴が残る", async () => {
  const server = await startServer()
  await approve(server)
  await exportBatch(server, [1])
  const user = await openDesk("/invoices/1")
  await user.click((await openStatus(user))("要確認"))
  expect(await screen.findByRole("alertdialog")).toHaveTextContent(
    "作成済みの全銀ファイル（出力 #1）は取り消されません。再び出力すると、二重に振り込むおそれがあります。"
  )
  await answer(user, "キャンセル")
  expect(await statuses(server)).toMatchObject({ 1: "exported" })

  await user.click((await openStatus(user))("要確認"))
  await answer(user, "要確認に戻す")
  expect(await screen.findByText("要確認に戻しました。")).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "draft" })
  expect(screen.getByLabelText("請求額（税込）")).not.toHaveAttribute("readonly")
  expect(screen.getByText("出力 #1 振込指定日 2028/02/29")).toBeInTheDocument()
  expect(screen.getByText(/二重に振り込むおそれがあります。/)).toBeInTheDocument()

  // もう一度確認する時も、作成済みのファイルがあることを示す。
  await user.click((await openStatus(user))("確認済み"))
  const review = await dialog("請求書の確認")
  expect(await review.findByText(/作成済みの全銀ファイル（出力 #1）/)).toBeInTheDocument()
  await user.click(review.getByRole("checkbox"))
  await user.click(review.getByRole("button", { name: "確認済みにする" }))
  await noDialog()
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "状態を変更　確認済み" })).toHaveFocus()
  )
  expect(await statuses(server)).toMatchObject({ 1: "approved" })
  await user.click(screen.getByRole("button", { name: "この請求書の出力履歴" }))
  const history = await dialog("この請求書の出力履歴")
  expect(await history.findByText("#1")).toBeInTheDocument()
})

test("詳細の状態から支払い済みにでき、保存していない変更がある間は進めない", async () => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk("/invoices/1")
  const number = screen.getByLabelText("請求番号")
  await user.type(number, "-改")
  const blocked = await openStatus(user)
  for (const name of ["出力済み", "支払い済み"]) {
    expect(blocked(name)).toHaveAttribute("aria-disabled", "true")
    expect(blocked(name)).toHaveTextContent("先に変更を保存してください")
  }
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument())
  await user.type(number, "{Backspace}{Backspace}")
  expect(screen.queryByText("未保存")).not.toBeInTheDocument()

  await user.click((await openStatus(user))("支払い済み"))
  await answer(user, "支払い済みにする")
  expect(await screen.findByText("支払い済みにしました。")).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "paid" })
  expect(screen.getByText(/支払い済みのため編集できません。/)).toBeInTheDocument()
  expect(number).toHaveAttribute("readonly")
  // 全銀ファイルを作っていない支払いは、出力済みに戻せない。
  const paid = await openStatus(user)
  expect(paid("出力済み")).toHaveAttribute("aria-disabled", "true")
  await user.click(paid("要確認"))
  await answer(user, "要確認に戻す")
  await waitFor(() => expect(number).not.toHaveAttribute("readonly"))
  expect(await statuses(server)).toMatchObject({ 1: "draft" })
})

test("詳細から1件だけ全銀出力する時も、一覧で複数社を選んでいる間は進めない", async () => {
  const server = await startServer()
  await addCompany(server)
  await approve(server, 1)
  await approve(server, 2)
  const user = await openDesk()
  await user.click(screen.getByRole("checkbox", { name: "表示中の請求書をすべて選択" }))
  await user.click(screen.getByRole("link", { name: "株式会社サンプル" }))
  await screen.findByRole("region", { name: "請求書詳細" })
  await user.click((await openStatus(user))("出力済み"))
  expect(await screen.findByText(/一覧で他社のチェックを外してください。/)).toBeInTheDocument()
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await screen.findByRole("table", { name: "請求書一覧" })
  await user.click(screen.getByRole("button", { name: "選択を解除" }))
  await user.click(screen.getByRole("link", { name: "株式会社サンプル" }))
  await screen.findByRole("region", { name: "請求書詳細" })
  await user.click((await openStatus(user))("出力済み"))
  const form = await dialog("全銀出力")
  expect(form.getByText("振込対象 1件")).toBeInTheDocument()
  await user.type(form.getByLabelText("振込指定日"), "20280229")
  await user.click(form.getByRole("button", { name: "出力内容を確認" }))
  const final = await dialog("振込データの最終確認")
  await user.click(final.getByRole("checkbox"))
  await user.click(final.getByRole("button", { name: "全銀ファイルを作成" }))
  await dialog("全銀ファイルを作成しました")
  await closeDialog(user)
  // 開いている詳細も、作成後の状態に変わる。
  expect(await screen.findByText(/出力済みのため編集できません。/)).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "exported", 2: "approved" })
})
