import type { BatchHistory, Invoice } from "@invoice/schemas"
import { screen, waitFor, within } from "@testing-library/react"
import type { UserEvent } from "@testing-library/user-event"
import { expect, test } from "vitest"

import {
  addCompany,
  approve,
  closeDialog,
  dialog,
  exportBatch,
  listed,
  openDesk,
  readdress,
  renderDesk,
  startServer,
  statuses,
} from "./desk"

const KAKUU = "架空商事株式会社"
const MIHON = "株式会社見本商事"

function pick(name: RegExp | string) {
  return screen.getByRole("checkbox", { name })
}

const pickAll = (client: string) => pick(`${client}の請求書をすべて選択`)
const exportButton = () => screen.getByRole("button", { name: "全銀出力" })
const readButton = () => screen.getByRole("button", { name: "AI追加読み取り" })

/** 行の状態のメニューを開く。 */
async function openStatus(user: UserEvent, invoice: RegExp) {
  const row = screen.getByRole("row", { name: invoice })
  await user.click(within(row).getByRole("button", { name: /^状態を変更/ }))
  return within(await screen.findByRole("menu"))
}

async function answer(user: UserEvent, button: string) {
  const question = await screen.findByRole("alertdialog")
  await user.click(within(question).getByRole("button", { name: button }))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
}

test("状態の件数、検索、並べ替え、請求合計が連動する", async () => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk()

  expect(document.title).toBe("請求書一覧 | 請求書デスク")
  expect(document.body).not.toHaveTextContent(/検証|実際の支払いには使えません/)
  // 名前も番号もない入力欄は、ブラウザが区別できない。
  for (const field of document.querySelectorAll<HTMLInputElement>("input, select, textarea")) {
    expect(field.id || field.name).not.toBe("")
  }
  expect(listed()).toEqual(["見知らぬ商店", "有限会社みほん", "株式会社サンプル"])
  expect(screen.getByText("入力済み 2件の請求合計").nextSibling).toHaveTextContent("¥68,200")
  expect(screen.getByRole("radio", { name: "要確認 2" })).toBeInTheDocument()

  const due = screen.getByRole("button", { name: "支払期限" })
  await user.click(due)
  expect(due.closest("th")).toHaveAttribute("aria-sort", "ascending")
  // 期限のない請求書は、どちらの向きでも末尾に置く。
  expect(listed()).toEqual(["株式会社サンプル", "有限会社みほん", "見知らぬ商店"])
  await user.click(due)
  expect(listed()).toEqual(["有限会社みほん", "株式会社サンプル", "見知らぬ商店"])

  await user.type(screen.getByRole("searchbox", { name: "請求書を検索" }), "ＴＥＳＴ-0007")
  expect(listed()).toEqual(["株式会社サンプル"])
  expect(screen.getByText("1 / 3件")).toBeInTheDocument()
  expect(readButton()).toBeDisabled()
  expect(screen.getByText("請求合計").nextSibling).toHaveTextContent("¥13,200")

  await user.click(screen.getByRole("radio", { name: "出力済み 0" }))
  expect(screen.getByText("条件に合う請求書がありません")).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: /AI追加読み取り/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "検索と絞り込みを解除" }))
  expect(listed()).toHaveLength(3)
  expect(screen.getByRole("searchbox")).toHaveFocus()
})

test("状態を問わず表示中の全行を選択でき、絞り込みで見えない分も合計に残る", async () => {
  const server = await startServer()
  await approve(server, 1, 13200)
  await approve(server, 2)
  const user = await openDesk()
  expect(readButton()).toBeDisabled()
  expect(exportButton()).toBeDisabled()

  const all = pick("表示中の請求書をすべて選択")
  await user.click(pick(/株式会社サンプル/))
  expect(all).toHaveAttribute("aria-checked", "mixed")
  await user.click(all)
  expect(screen.getByText("3件を選択中")).toBeInTheDocument()
  // 要確認が混ざる間は、AIの追加読み取りだけができる。
  expect(readButton()).toBeEnabled()
  expect(exportButton()).toBeDisabled()
  expect(exportButton()).toHaveAccessibleDescription(
    "要確認の請求書があるため、全銀出力できません。"
  )
  await user.click(pick(/見知らぬ商店/))
  expect(screen.getByText("2件を選択中")).toBeInTheDocument()
  expect(screen.getByText("振込合計")).toHaveTextContent("¥68,200")
  expect(exportButton()).toBeEnabled()

  await user.type(screen.getByRole("searchbox"), "みほん")
  expect(screen.getByText("2件を選択中（うち表示外1件）")).toBeInTheDocument()
  expect(screen.getByText("振込合計")).toHaveTextContent("¥68,200")
  // すべて選択の操作は、表示中の行だけに効く。
  await user.click(all)
  expect(screen.getByText("1件を選択中（うち表示外1件）")).toBeInTheDocument()
  expect(screen.getByText("振込合計")).toHaveTextContent("¥13,200")

  await user.click(screen.getByRole("button", { name: "選択を解除" }))
  expect(exportButton()).toBeDisabled()
  expect(readButton()).toBeDisabled()
  // チェックボックスの操作では詳細を開かない。
  expect(window.location.pathname).toBe("/")
})

test("選択後に変更された請求書は、更新すると出力対象から外れる", async () => {
  const server = await startServer()
  await approve(server)
  const user = await openDesk()
  await user.click(screen.getByRole("checkbox", { name: /株式会社サンプル/ }))
  await approve(server, 1, 13200)

  await user.click(screen.getByRole("button", { name: "全銀出力" }))
  expect(
    await screen.findByText(
      "選択した請求書が変更されました。一覧で金額と選択を再確認してください。"
    )
  ).toBeInTheDocument()
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(screen.getByRole("checkbox", { name: /株式会社サンプル/ })).not.toBeChecked()
})

test("選んだ請求書だけを全銀出力し、履歴から同じファイルを取得できる", async () => {
  const server = await startServer()
  await approve(server, 1)
  await approve(server, 2)
  const user = await openDesk()
  await user.click(pick(/株式会社サンプル/))
  await user.click(exportButton())

  const form = await dialog("全銀出力")
  expect(form.getByText("振込対象 1件")).toBeInTheDocument()
  expect(form.queryByText(/再出力|検証/)).not.toBeInTheDocument()
  await user.click(await form.findByRole("button", { name: "出力内容を確認" }))
  expect(form.getByRole("alert")).toHaveTextContent("振込指定日を入力してください。")
  expect(form.getByLabelText("振込指定日")).toHaveFocus()
  // 依頼人は請求先の設定で決まり、ここでは変えられない。
  const sender = form.getByRole("table", { name: "振込依頼人" })
  expect(sender).toHaveTextContent(KAKUU)
  expect(sender).toHaveTextContent("ﾃｽﾄ ｿｳｷﾝﾌｶ")
  expect(sender).toHaveTextContent("0000")
  expect(form.getAllByRole("textbox")).toEqual([form.getByLabelText("振込指定日")])
  const date = form.getByLabelText("振込指定日")
  await user.type(date, "20270229")
  // blurでダイアログの高さを変えると、押しかけたボタンがポインターから外れる。
  await user.tab()
  expect(form.queryByText(/実在する日付/)).not.toBeInTheDocument()
  await user.click(form.getByRole("button", { name: "出力内容を確認" }))
  expect(date).toBeInvalid()
  expect(form.getByText(/実在する日付/)).toBeInTheDocument()
  expect(date).toHaveFocus()
  expect(server.sent).not.toContain("POST /api/batches/preview")
  await user.clear(date)
  await user.type(date, "２０２８０２２８")
  const picker = form.getByRole("button", { name: "振込指定日をカレンダーで選択" })
  await user.click(picker)
  const calendar = await dialog("振込指定日を選択")
  await waitFor(() => expect(calendar.getByRole("button", { name: /2028年2月28日/ })).toHaveFocus())
  await user.keyboard("{Escape}")
  await waitFor(() => expect(picker).toHaveFocus())
  expect(date).toHaveValue("2028/02/28")
  await user.click(picker)
  await user.keyboard("{ArrowRight}{Enter}")
  await waitFor(() => expect(date).toHaveValue("2028/02/29"))
  await user.click(form.getByRole("button", { name: "出力内容を確認" }))

  const last = await dialog("振込データの最終確認")
  expect(last.getByRole("table", { name: "振込先" })).toHaveTextContent("ｶ)ｻﾝﾌﾟﾙ")
  await user.click(last.getByRole("button", { name: "戻る" }))
  const again = await dialog("全銀出力")
  expect(again.getByLabelText("振込指定日")).toHaveValue("2028/02/29")
  await user.click(again.getByRole("button", { name: "出力内容を確認" }))

  const final = await dialog("振込データの最終確認")
  const create = final.getByRole("button", { name: "全銀ファイルを作成" })
  expect(create).toBeDisabled()
  await user.click(final.getByRole("checkbox"))
  expect(await statuses(server)).toMatchObject({ 1: "approved", 2: "approved" })
  await user.click(create)

  const done = await dialog("全銀ファイルを作成しました")
  expect(done.getByRole("link", { name: "ダウンロード" })).toHaveAttribute(
    "href",
    "/api/batches/1/file?ledger=demo"
  )
  await closeDialog(user)
  expect(await statuses(server)).toMatchObject({ 1: "exported", 2: "approved" })
  expect(exportButton()).toBeDisabled()
  expect(screen.getByText("請求書を選択してください。")).toBeInTheDocument()

  await user.click(screen.getByRole("button", { name: "出力履歴" }))
  const history = await dialog("全銀出力履歴")
  const table = await history.findByRole("table", { name: "全銀出力履歴" })
  expect(within(table).getByRole("cell", { name: KAKUU })).toBeInTheDocument()
  expect(within(table).getByRole("cell", { name: "¥13,200" })).toBeInTheDocument()
  expect(table).toHaveTextContent("株式会社サンプル")
  expect(table).toHaveTextContent("TEST-0007")
  expect(table).toHaveTextContent("TEST-zengin-2028-02-29-1.dat")
  expect(table).not.toHaveTextContent("有限会社みほん")
  expect(table).toHaveTextContent(/\d{4}\/\d\d\/\d\d \d\d:\d\d/)
  expect(within(table).getByRole("link")).toHaveAttribute("href", "/api/batches/1/file?ledger=demo")
})

test("振込指定日が同じでも、出力番号から対象の請求書とファイルを区別できる", async () => {
  const server = await startServer()
  for (const id of [1, 2]) {
    await approve(server, id)
    await exportBatch(server, [id])
  }
  const user = await openDesk()
  await user.click(screen.getByRole("button", { name: "出力履歴" }))
  const history = await dialog("全銀出力履歴")
  const table = await history.findByRole("table", { name: "全銀出力履歴" })
  for (const [id, number] of [
    [1, "TEST-0007"],
    [2, "M-0002"],
  ] as const) {
    const row = within(table).getByRole("row", { name: new RegExp(number) })
    expect(row).toHaveTextContent(`#${id}`)
    expect(within(row).getByRole("link")).toHaveAttribute(
      "href",
      `/api/batches/${id}/file?ledger=demo`
    )
  }
  await closeDialog(user)
  await user.click(screen.getByRole("link", { name: "株式会社サンプル" }))
  await screen.findByRole("region", { name: "請求書詳細" })
  await user.click(screen.getByRole("button", { name: "この請求書の出力履歴" }))
  const only = await (
    await dialog("この請求書の出力履歴")
  ).findByRole("table", { name: "全銀出力履歴" })
  expect(only).toHaveTextContent("TEST-0007")
  expect(only).not.toHaveTextContent("M-0002")
  await closeDialog(user)
  // メニューの出力履歴は、詳細を開いていても台帳全体を示す。
  await user.click(screen.getByRole("button", { name: "出力履歴" }))
  const whole = await (await dialog("全銀出力履歴")).findByRole("table", { name: "全銀出力履歴" })
  expect(whole).toHaveTextContent("TEST-0007")
  expect(whole).toHaveTextContent("M-0002")
})

test("出力済みを含む再出力は、過去の出力を示し、二重振込の確認も済むまで作成できない", async () => {
  const server = await startServer()
  await approve(server, 1)
  await approve(server, 2)
  await exportBatch(server, [1])
  const user = await openDesk()
  await user.click(pickAll(KAKUU))
  await user.click(pick(/見知らぬ商店/))
  expect(screen.getByText("再出力 1件を含む")).toBeInTheDocument()
  await user.click(exportButton())

  const form = await dialog("全銀出力")
  expect(form.getByText("再出力 1件")).toBeInTheDocument()
  const targets = within(form.getByRole("table", { name: "振込対象の請求書" }))
  expect(await targets.findByRole("cell", { name: "#1（2028/02/29）" })).toBeInTheDocument()
  expect(targets.getByRole("row", { name: /TEST-0007/ })).toHaveTextContent("#1（2028/02/29）")
  expect(targets.getByRole("row", { name: /M-0002/ })).toHaveTextContent("なし")
  await user.type(form.getByLabelText("振込指定日"), "20280331")
  await user.click(form.getByRole("button", { name: "出力内容を確認" }))

  const final = await dialog("振込データの最終確認")
  expect(
    final.getByText("再出力 1件").closest('[role="dialog"] [data-slot="alert"]')
  ).toHaveTextContent("株式会社サンプル TEST-0007 ¥13,200 過去の出力 #1（2028/02/29）")
  const create = final.getByRole("button", { name: "全銀ファイルを作成" })
  await user.click(final.getByRole("checkbox", { name: /振込先・金額を確認しました/ }))
  expect(create).toBeDisabled()
  await user.click(final.getByRole("checkbox", { name: /二重振込にならないことを確認しました/ }))
  await user.click(create)
  await dialog("全銀ファイルを作成しました")
  await closeDialog(user)
  expect(await statuses(server)).toMatchObject({ 1: "exported", 2: "exported", 3: "draft" })
  // 出力した分だけ選択から外れる。
  expect(screen.getByText("請求書を選択してください。")).toBeInTheDocument()

  // 前回のファイルも残り、別々に取得できる。
  await user.click(screen.getByRole("button", { name: "出力履歴" }))
  const table = await (await dialog("全銀出力履歴")).findByRole("table", { name: "全銀出力履歴" })
  expect(
    within(table)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"))
  ).toEqual(["/api/batches/2/file?ledger=demo", "/api/batches/1/file?ledger=demo"])
})

test("過去の出力を確かめられない間は、再出力に進めない", async () => {
  const server = await startServer()
  await approve(server)
  await exportBatch(server, [1])
  const user = await openDesk()
  await user.click(pick(/株式会社サンプル/))
  server.breakNext("/api/batches")
  await user.click(exportButton())
  const form = await dialog("全銀出力")
  expect(await form.findByRole("alert")).toHaveTextContent("サーバーに接続できません。")
  expect(form.getByRole("button", { name: "出力内容を確認" })).toBeDisabled()
})

test("出力履歴は出力した時点の会社と金額を残し、後から直した請求書の値に置き換えない", async () => {
  const server = await startServer()
  await approve(server)
  await exportBatch(server, [1])
  const exported = await server.request<Invoice>("GET", "/api/invoices/1")
  await server.request("POST", "/api/invoices/1/status", {
    revision: exported.revision,
    status: "draft",
  })
  const { revision, data } = await server.request<Invoice>("GET", "/api/invoices/1")
  await server.request("PUT", "/api/invoices/1", {
    revision,
    data: { ...data, invoice_number: "TEST-0007-訂正" },
    amount: 13000,
    memo: "振込手数料を差し引く",
    approve: true,
  })
  await exportBatch(server, [1])
  const { history } = await server.request<{ history: BatchHistory[] }>("GET", "/api/batches")
  expect(history).toHaveLength(2)

  const user = await openDesk()
  await user.click(screen.getByRole("button", { name: "出力履歴" }))
  const table = await (await dialog("全銀出力履歴")).findByRole("table", { name: "全銀出力履歴" })
  const [, latest, first] = within(table).getAllByRole("row")
  expect(latest).toHaveTextContent("#2")
  expect(latest).toHaveTextContent("株式会社サンプル TEST-0007-訂正 ¥13,000")
  expect(first).toHaveTextContent("#1")
  expect(first).toHaveTextContent("株式会社サンプル TEST-0007 ¥13,200")
  expect(first).not.toHaveTextContent("訂正")
  expect(first).toHaveTextContent(KAKUU)
})

test("請求先ごとにまとめて選択と絞り込みができ、全銀出力は1社ずつに限る", async () => {
  const server = await startServer()
  await addCompany(server)
  await readdress(server, 3, "どこかの会社 御中")
  await approve(server, 1)
  await approve(server, 2)
  const user = await openDesk()

  // 未分類は見落とさないよう先頭に置き、請求書の宛名をそのまま示す。
  expect(listed()).toEqual(["見知らぬ商店", "株式会社サンプル", "有限会社みほん"])
  const heading = (name: RegExp) => screen.getByRole("rowheader", { name })
  expect(heading(/^未分類/)).toHaveTextContent("請求先を決められません。")
  expect(screen.getByRole("row", { name: /X-0003/ })).toHaveTextContent("宛名 どこかの会社 御中")
  expect(heading(new RegExp(KAKUU))).toHaveTextContent("1件小計 ¥13,200")
  expect(heading(new RegExp(MIHON))).toHaveTextContent("1件小計 ¥55,000")

  // 1社だけなら出力でき、2社目を選ぶと止まる。AIの読み取りは会社をまたげる。
  await user.click(pickAll(KAKUU))
  expect(exportButton()).toBeEnabled()
  await user.click(pickAll(MIHON))
  expect(screen.getByText("2件を選択中")).toBeInTheDocument()
  expect(exportButton()).toBeDisabled()
  expect(exportButton()).toHaveAccessibleDescription(
    "全銀出力は1社ずつです。他社のチェックを外してください。"
  )
  expect(readButton()).toBeEnabled()
  // 絞り込んで見えなくしただけでは、他社の選択は外れない。
  await user.selectOptions(screen.getByLabelText("請求先で絞り込む"), `${MIHON}（1件）`)
  expect(listed()).toEqual(["有限会社みほん"])
  expect(screen.getByText("2件を選択中（うち表示外1件）")).toBeInTheDocument()
  expect(exportButton()).toBeDisabled()

  // 行の状態から1件だけ出力する時も、他社を選んでいる間は進めない。
  await user.click(
    (await openStatus(user, /M-0002/)).getByRole("menuitemradio", { name: /出力済み/ })
  )
  expect(await screen.findByText(/一覧で他社のチェックを外してください。/)).toBeInTheDocument()
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "選択を解除" }))
  await user.click(
    (await openStatus(user, /M-0002/)).getByRole("menuitemradio", { name: /出力済み/ })
  )
  const form = await dialog("全銀出力")
  expect(form.getByText("振込対象 1件")).toBeInTheDocument()
  // 依頼人は、支払う会社のものだけを使う。
  const sender = form.getByRole("table", { name: "振込依頼人" })
  expect(sender).toHaveTextContent(MIHON)
  expect(sender).toHaveTextContent("ｶ)ﾐﾎﾝｼﾖｳｼﾞ")
  expect(sender).not.toHaveTextContent(KAKUU)
  await user.type(form.getByLabelText("振込指定日"), "20280229")
  await user.click(form.getByRole("button", { name: "出力内容を確認" }))
  const final = await dialog("振込データの最終確認")
  await user.click(final.getByRole("checkbox"))
  await user.click(final.getByRole("button", { name: "全銀ファイルを作成" }))
  await dialog("全銀ファイルを作成しました")
  await closeDialog(user)
  const { history } = await server.request<{ history: BatchHistory[] }>("GET", "/api/batches")
  expect(history).toMatchObject([{ client_name: MIHON, count: 1, total: 55000 }])

  await user.selectOptions(screen.getByLabelText("請求先で絞り込む"), "未分類（1件）")
  expect(listed()).toEqual(["見知らぬ商店"])
  await user.click(pickAll("未分類"))
  expect(exportButton()).toHaveAccessibleDescription(
    "未分類の請求書があるため、全銀出力できません。"
  )
})

test("依頼人が未設定の会社は全銀出力できず、その会社の設定を開ける", async () => {
  const server = await startServer()
  await addCompany(server, { sender: null })
  await approve(server, 2)
  const user = await openDesk()
  await user.click(pickAll(MIHON))
  expect(exportButton()).toBeDisabled()
  expect(screen.getByText(`${MIHON}の依頼人が未設定です。`)).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "設定を開く" }))
  await dialog("請求先を編集")
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(MIHON)
})

test("請求元と番号が同じで請求先だけが違う請求書を、選択と状態の操作で区別できる", async () => {
  const server = await startServer()
  await addCompany(server)
  const { data } = await server.request<Invoice>("GET", "/api/invoices/1")
  const { revision } = await server.request<Invoice>("GET", "/api/invoices/2")
  await server.request("PUT", "/api/invoices/2", {
    revision,
    data: { ...data, recipient: MIHON },
    amount: null,
    memo: "",
    approve: false,
  })
  const user = await openDesk()
  await user.click(pick(`請求書を選択　株式会社サンプル　TEST-0007　${MIHON}`))
  expect(pick(`請求書を選択　株式会社サンプル　TEST-0007　${KAKUU}`)).not.toBeChecked()
  expect(pickAll(MIHON)).toBeChecked()
  expect(
    screen.getByRole("button", {
      name: `状態を変更　要確認　株式会社サンプル　TEST-0007　${MIHON}`,
    })
  ).toBeInTheDocument()
})

test("一覧の状態から確認に進み、支払い済みの記録と取り消しは確かめてから行う", async () => {
  const server = await startServer()
  await approve(server, 1)
  await exportBatch(server, [1])
  const user = await openDesk()

  // 出力済みへは、確認を済ませた請求書のファイルを作った時だけ進める。
  const draft = await openStatus(user, /M-0002/)
  expect(draft.getByRole("menuitemradio", { name: /^要確認/ })).toBeChecked()
  expect(draft.getByRole("menuitemradio", { name: /^出力済み/ })).toHaveAttribute(
    "aria-disabled",
    "true"
  )
  await user.click(draft.getByRole("menuitemradio", { name: /^支払い済み/ }))
  expect(await screen.findByRole("alertdialog")).toHaveTextContent(
    /有限会社みほん M-0002.*振込は行いません。全銀出力の対象から外れます。.*確認を完了していません。/s
  )
  await answer(user, "キャンセル")
  expect(await statuses(server)).toMatchObject({ 2: "draft" })

  await user.click(
    (await openStatus(user, /TEST-0007/)).getByRole("menuitemradio", { name: /^支払い済み/ })
  )
  await answer(user, "支払い済みにする")
  expect(
    await screen.findByText("「株式会社サンプル」を支払い済みにしました。")
  ).toBeInTheDocument()
  expect(await statuses(server)).toMatchObject({ 1: "paid" })
  await screen.findByRole("radio", { name: "支払い済み 1" })
  await user.click(pick(/株式会社サンプル/))
  expect(exportButton()).toHaveAccessibleDescription(
    "支払い済みの請求書があるため、全銀出力できません。"
  )

  // 直前が出力済みなら、ファイルを作り直さずに戻せる。選択も保つ。
  await user.click(
    (await openStatus(user, /TEST-0007/)).getByRole("menuitemradio", { name: /^出力済み/ })
  )
  expect(await screen.findByRole("alertdialog")).toHaveTextContent(
    "全銀ファイルは新しく作成しません。"
  )
  await answer(user, "出力済みに戻す")
  await screen.findByRole("radio", { name: "出力済み 1" })
  expect(await statuses(server)).toMatchObject({ 1: "exported" })
  expect(pick(/株式会社サンプル/)).toBeChecked()
  const { history } = await server.request<{ history: BatchHistory[] }>("GET", "/api/batches")
  expect(history).toHaveLength(1)

  // 確認済みへは、詳細で原本と照合するダイアログを通る。
  await user.click(
    (await openStatus(user, /M-0002/)).getByRole("menuitemradio", { name: /^確認済み/ })
  )
  const review = await dialog("請求書の確認")
  expect(await review.findByText("以下を修正してから確認を完了してください。")).toBeInTheDocument()
  expect(window.location.pathname).toBe("/invoices/2")
  expect(await statuses(server)).toMatchObject({ 2: "draft" })
})

test("状態を変えた行が絞り込みから外れても、操作位置を失わない", async () => {
  const server = await startServer()
  await approve(server, 1)
  const user = await openDesk()
  // 開いた直後は動かさず、メニューから順に操作できるようにする。
  expect(document.body).toHaveFocus()
  await user.click(screen.getByRole("radio", { name: "確認済み 1" }))
  const menu = await openStatus(user, /TEST-0007/)
  await user.click(menu.getByRole("menuitemradio", { name: /^支払い済み/ }))
  await answer(user, "支払い済みにする")
  expect(await screen.findByText("条件に合う請求書がありません")).toBeInTheDocument()
  expect(screen.getByRole("heading", { name: "請求書一覧" })).toHaveFocus()
})

test("一覧を読み込めないときは理由を示し、更新で復旧する", async () => {
  const server = await startServer()
  server.breakNext("/api/invoices")
  const user = renderDesk("/invoices/2")
  expect(await screen.findByText("請求書を読み込めませんでした")).toBeInTheDocument()
  expect(screen.getByText("一覧を更新してください。")).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "一覧を更新" }))
  // 開こうとしていた請求書を表示する。
  expect(await screen.findByRole("heading", { name: "有限会社みほん" })).toBeInTheDocument()
})
