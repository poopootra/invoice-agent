import type { Invoice } from "@invoice/schemas"
import { screen, waitFor, within } from "@testing-library/react"
import { expect, test } from "vitest"

import {
  addCompany,
  approve,
  closeDialog,
  dialog,
  exportBatch,
  noDialog,
  openDesk,
  startServer,
  statuses,
} from "./desk"

const readButton = () => screen.getByRole("button", { name: "AI追加読み取り" })

test("送信先を確かめて追加読取し、差のある値を選んで編集欄に反映する", async () => {
  const server = await startServer()
  const user = await openDesk("/invoices/1")
  await user.type(screen.getByLabelText("請求番号"), "-編集中")
  const source = screen.getByRole("button", { name: /原本情報・AI/ })
  expect(screen.queryByRole("button", { name: "読取・比較" })).not.toBeInTheDocument()
  await user.click(source)
  await user.click(screen.getByRole("button", { name: "読取・比較" }))
  const before = await dialog("取り込み時のデータ")
  await user.click(before.getByRole("button", { name: "AI追加読み取り" }))

  const read = await dialog("AI追加読み取り")
  expect(await read.findByRole("checkbox", { name: /ChatGPT/ })).toBeChecked()
  expect(read.getByRole("checkbox", { name: "Claude" })).not.toBeChecked()
  expect(read.getByText(/請求書1\.pdf.*を ChatGPT \/ Codex に送信します。/)).toBeInTheDocument()
  expect(server.sent).not.toContain("POST /api/compare")
  await user.click(read.getByRole("button", { name: "1件を送信して読み取る" }))

  // 読み取りが終わると、そのまま比較を表示する。
  const compared = await dialog("AIの読み取り結果")
  const table = within(compared.getByRole("table"))
  expect(table.getByText("13,300")).toHaveAttribute("title", "取り込み時の値と異なります")
  await user.click(compared.getByRole("checkbox", { name: /差のある項目だけを表示（2項目）/ }))
  expect(table.queryByText("税抜金額")).not.toBeInTheDocument()

  // 続けて開いたダイアログを閉じても、最初に押したボタンへ戻る。
  await closeDialog(user)
  await waitFor(() => expect(source).toHaveFocus())
  await user.click(source)
  await user.click(screen.getByRole("button", { name: "AI結果を比較" }))
  const reopened = await dialog("AIの読み取り結果")
  await user.click(reopened.getByRole("button", { name: "編集欄に反映" }))
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "編集欄に反映" })
  )
  await noDialog()
  expect(screen.getByLabelText("請求額（税込）")).toHaveValue("13,300")
  expect(screen.getByLabelText("請求番号")).toHaveValue("TEST-0007")
  expect(screen.getByText("未保存")).toBeInTheDocument()
  // 反映しただけでは台帳は変わらない。
  expect(await server.request<Invoice>("GET", "/api/invoices/1")).toMatchObject({
    data: { total: 13200 },
    readings: { "ChatGPT / Codex": { total: 13300 } },
  })
})

test("一覧で選んだ請求書だけを、会社をまたいで選び直さずに読み取り、失敗した分を知らせる", async () => {
  const server = await startServer()
  await addCompany(server)
  await approve(server, 1)
  await exportBatch(server, [1])
  const user = await openDesk()
  expect(readButton()).toBeDisabled()
  await user.click(screen.getByRole("checkbox", { name: /株式会社サンプル/ }))
  await user.click(screen.getByRole("checkbox", { name: /有限会社みほん/ }))
  await user.click(readButton())
  const read = await dialog("AI追加読み取り")
  await read.findByRole("checkbox", { name: /ChatGPT/ })
  // 対象は一覧で決まっている。選び直すのは送信先のAIだけ。
  expect(read.queryByText(/読み取る請求書/)).not.toBeInTheDocument()
  expect(read.queryByText(/見知らぬ商店|請求書3\.pdf/)).not.toBeInTheDocument()
  expect(read.getAllByRole("checkbox")).toEqual([
    read.getByRole("checkbox", { name: /ChatGPT/ }),
    ...read.getAllByRole("checkbox", { name: /Claude|Antigravity|Gemini/ }),
  ])
  await user.click(read.getByRole("checkbox", { name: "Claude" }))
  expect(
    read.getByText(/選択した2件の全3ページの画像.*ChatGPT \/ Codex と Claude に送信します。/)
  ).toBeInTheDocument()
  expect(server.sent).not.toContain("POST /api/compare")
  await user.click(read.getByRole("button", { name: "4件を送信して読み取る" }))

  await read.findByText("完了 2件 ／ 全4件")
  const results = within(read.getByRole("list", { name: "読み取りの結果" }))
  expect(results.getAllByText("Claudeの応答を確認できませんでした。")).toHaveLength(2)
  expect(server.sent.filter((line) => line === "POST /api/compare")).toHaveLength(4)
  // 比較用に読み取っても、確認や出力の状態と保存済みの値は変わらない。
  expect(await statuses(server)).toMatchObject({ 1: "exported", 2: "draft" })
  const [, exported] = results.getAllByRole("button", { name: "結果を見る" })
  await user.click(exported as HTMLElement)
  await noDialog()
  await user.click(await screen.findByRole("button", { name: /原本情報・AI/ }))
  await user.click(await screen.findByRole("button", { name: "AI結果を比較" }))
  const compared = await dialog("AIの読み取り結果")
  expect(compared.getByText("13,300")).toBeInTheDocument()
  // 出力済みの請求書では比較だけができる。
  expect(window.location.pathname).toBe("/invoices/1")
  expect(compared.queryByRole("button", { name: "編集欄に反映" })).not.toBeInTheDocument()
})

test("一覧で1件だけを選んで読み取ると、終わりしだいその請求書を開く", async () => {
  await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("checkbox", { name: /有限会社みほん/ }))
  // 絞り込みで見えなくなっても、選んだ請求書だけを読み取る。
  await user.type(screen.getByRole("searchbox"), "サンプル")
  await user.click(readButton())
  const read = await dialog("AI追加読み取り")
  await read.findByRole("checkbox", { name: /ChatGPT/ })
  expect(read.getByText(/請求書2\.pdfの全2ページの画像/)).toBeInTheDocument()
  await user.click(read.getByRole("button", { name: "1件を送信して読み取る" }))
  expect(await screen.findByRole("heading", { name: "有限会社みほん" })).toBeInTheDocument()
  expect(window.location.pathname).toBe("/invoices/2")
  await user.click(screen.getByRole("button", { name: /原本情報・AI/ }))
  expect(screen.getByRole("button", { name: "AI結果を比較" })).toBeInTheDocument()
})

test("選んだ後に変更された請求書は、AIに送る前に見直させる", async () => {
  const server = await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("checkbox", { name: /株式会社サンプル/ }))
  await approve(server)
  await user.click(readButton())
  expect(await screen.findByText(/選択した請求書が変更されました。/)).toBeInTheDocument()
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(server.sent).not.toContain("GET /api/providers")
})

test("サーバーに届かなくなったら、残りの送信を止める", async () => {
  const server = await startServer()
  const user = await openDesk()
  await user.click(screen.getByRole("checkbox", { name: "表示中の請求書をすべて選択" }))
  await user.click(readButton())
  const read = await dialog("AI追加読み取り")
  await read.findByRole("checkbox", { name: /ChatGPT/ })
  server.breakNext("/api/compare")
  await user.click(read.getByRole("button", { name: "3件を送信して読み取る" }))
  await read.findByText("完了 0件 ／ 全3件")
  expect(read.getAllByText("中止")).toHaveLength(2)
  expect(server.sent.filter((line) => line === "POST /api/compare")).toHaveLength(1)
  await closeDialog(user)
  await waitFor(() => expect(readButton()).toHaveFocus())
})
