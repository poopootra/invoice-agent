import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Invoice } from "@invoice/schemas"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { expect, test } from "vitest"

import { dialog, listed, noDialog, openDesk, startServer } from "./desk"

/** ブラウザで選んだファイル。フォルダから選んだ場合は relative に相対パスを付ける。 */
async function pick(path: string, relative = "") {
  const file = new File([await readFile(path)], path.split("/").at(-1) ?? "", {
    type: "application/pdf",
  })
  if (relative) Object.defineProperty(file, "webkitRelativePath", { value: relative })
  return file
}

async function openImport(folder: string) {
  const user = await openDesk()
  await user.click(screen.getByRole("button", { name: "PDFを取り込む" }))
  const area = await dialog("PDFを取り込む")
  const field = area.getByLabelText("原本フォルダ")
  await waitFor(() => expect(field).not.toHaveAttribute("readonly"))
  if (folder) {
    await user.type(field, folder)
    await user.click(area.getByRole("button", { name: "設定" }))
    await area.findByRole("button", { name: /原本フォルダを変更/ })
  }
  return { user, area }
}

test("選んだPDFを原本と照合し、手入力用に登録する。同じ内容は二重に登録しない", async () => {
  const server = await startServer()
  const { user, area } = await openImport("")
  // フォルダを設定する前に選んだPDFは、設定した時点で照合する。
  await user.upload(area.getByLabelText("取り込むPDF"), [
    await pick(join(server.folder, "請求書4.pdf")),
    await pick(join(server.folder, "請求書1.pdf")),
    await pick(join(server.folder, "2月/請求書5.pdf")),
  ])
  await area.findByText(/^3件を選択中です。/)
  expect(server.sent).not.toContain("POST /api/source/resolve")
  await writeFile(join(server.folder, "2月/請求書5.pdf"), "差し替え")
  await user.type(area.getByLabelText("原本フォルダ"), server.folder)
  await user.click(area.getByRole("button", { name: "設定" }))

  expect(await area.findByText("取り込めるPDF 2件 ／ 対象外 1件")).toBeInTheDocument()
  expect(area.getByText(/^請求書5\.pdf 一致するPDFが見つかりません。/)).toBeInTheDocument()
  expect(area.getByRole("radio", { name: "手入力" })).toBeChecked()
  await user.click(area.getByRole("button", { name: "2件を取り込む" }))
  await noDialog()

  expect(await screen.findByText(/^新規 1件 登録済み 1件/)).toBeInTheDocument()
  expect(listed()).toEqual(["請求元未入力", "見知らぬ商店", "有限会社みほん", "株式会社サンプル"])
  const added = await server.request<Invoice>("GET", "/api/invoices/4")
  expect(added).toMatchObject({
    provider: "手入力",
    source_path: join(server.folder, "請求書4.pdf"),
    data: { issuer: null, items: [] },
  })
})

test("フォルダを一覧から選び、サブフォルダのPDFをパスで指定できる", async () => {
  const server = await startServer()
  const { user, area } = await openImport("")
  await user.type(area.getByLabelText("原本フォルダ"), server.root)
  await user.click(area.getByRole("button", { name: "参照…" }))
  const folders = within(await area.findByRole("region", { name: "原本フォルダを選択" }))
  await user.click(folders.getByRole("button", { name: "原本" }))
  await folders.findByText(server.folder)
  await user.click(folders.getByRole("button", { name: "このフォルダを設定" }))
  await area.findByRole("button", { name: /原本フォルダを変更/ })
  expect(area.queryByLabelText("原本フォルダ")).not.toBeInTheDocument()
  await user.click(area.getByRole("button", { name: /原本フォルダを変更/ }))
  expect(area.getByLabelText("原本フォルダ")).toHaveValue(server.folder)
  await user.click(area.getByRole("button", { name: /原本フォルダを変更/ }))

  await user.click(area.getByRole("tab", { name: "パスで指定" }))
  const path = area.getByLabelText("PDFまたはフォルダのパス")
  await user.type(path, "../")
  await user.click(area.getByRole("button", { name: "PDFを探す" }))
  expect(await area.findByRole("alert")).toHaveTextContent(/原本フォルダの中にあるPDF/)
  await user.clear(path)
  await user.click(area.getByRole("button", { name: "PDFを探す" }))
  expect(await area.findByText("取り込めるPDF 5件")).toBeInTheDocument()
  expect(area.getByText("登録済み #2")).toBeInTheDocument()
  await user.type(path, "2月")
  await user.click(area.getByRole("button", { name: "PDFを探す" }))
  await area.findByText("取り込めるPDF 1件")
  await user.click(area.getByRole("button", { name: "1件を取り込む" }))
  await noDialog()
  expect(await server.request<Invoice>("GET", "/api/invoices/4")).toMatchObject({
    source_path: join(server.folder, "2月/請求書5.pdf"),
  })
})

test("AIへの送信は明示して選んだときだけ行い、送信先を示す", async () => {
  const server = await startServer()
  const { user, area } = await openImport(server.folder)
  await user.click(area.getByRole("tab", { name: "パスで指定" }))
  await user.type(area.getByLabelText("PDFまたはフォルダのパス"), "請求書4.pdf")
  await user.click(area.getByRole("button", { name: "PDFを探す" }))
  await area.findByText("取り込めるPDF 1件")
  expect(area.queryByText(/に送信し、/)).not.toBeInTheDocument()
  await user.click(area.getByRole("radio", { name: "AIで読み取る" }))
  expect(area.getByText(/ChatGPT \/ Codex に送信し、/)).toBeInTheDocument()
  await user.click(area.getByRole("button", { name: "1件を送信して読み取る" }))
  await noDialog()
  expect(await server.request<Invoice>("GET", "/api/invoices/4")).toMatchObject({
    provider: "ChatGPT / Codex",
    status: "draft",
    data: { issuer: "株式会社サンプル 東京支店" },
  })
})

test("抽出済みのJSONと独自スキーマを、1件のPDFに付けて登録する", async () => {
  const server = await startServer()
  const { data, schema } = await server.request<Invoice>("GET", "/api/invoices/1")
  const custom = {
    ...schema,
    properties: {
      ...schema.properties,
      project: { title: "案件名", type: ["string", "null"] },
      details: { title: "案件の詳細", type: ["object", "null"] },
    },
  }
  const { user, area } = await openImport(server.folder)
  await user.upload(area.getByLabelText("取り込むPDF"), [
    await pick(join(server.folder, "請求書4.pdf")),
    await pick(join(server.folder, "2月/請求書5.pdf")),
  ])
  await area.findByText("取り込めるPDF 2件")
  await user.click(area.getByRole("radio", { name: "JSONを読み込む" }))
  expect(area.getByText("PDFを1件だけ選択したときに使えます。")).toBeInTheDocument()
  expect(area.getByRole("button", { name: "2件を取り込む" })).toBeDisabled()

  await user.upload(
    area.getByLabelText("取り込むPDF"),
    await pick(join(server.folder, "請求書4.pdf"))
  )
  await area.findByText("取り込めるPDF 1件")
  const extracted = JSON.stringify({ ...data, project: "春の広報" })
  await user.upload(
    area.getByLabelText("抽出済みのJSON"),
    new File([extracted], "抽出.json", { type: "application/json" })
  )
  await area.findByText("抽出.json")
  // 標準のスキーマにない項目は受け付けない。PDFを選び直さずに試し直せる。
  await user.click(area.getByRole("button", { name: "1件を取り込む" }))
  expect(await area.findByRole("alert")).toHaveTextContent(/指定スキーマに合いません/)
  expect(area.getByText("取り込めるPDF 1件")).toBeInTheDocument()

  await user.click(area.getByRole("button", { name: "抽出項目の設定" }))
  await user.upload(
    area.getByLabelText("独自のJSON Schema"),
    new File([JSON.stringify(custom)], "schema.json", { type: "application/json" })
  )
  await area.findByRole("button", { name: "抽出項目の設定 schema.json" })
  await user.click(area.getByRole("button", { name: "1件を取り込む" }))
  await noDialog()
  await user.click(screen.getAllByRole("link", { name: "株式会社サンプル" })[0] as HTMLElement)
  expect(await screen.findByLabelText("案件名")).toHaveValue("春の広報")

  // 独自項目でJSONを入力し始めた時点から、保存されていない入力を保護する。
  const details = screen.getByLabelText("案件の詳細")
  fireEvent.change(details, { target: { value: '{"部門":' } })
  expect(details).toBeInvalid()
  expect(screen.getByText("未保存")).toBeInTheDocument()
  await user.click(screen.getByRole("link", { name: "一覧に戻る" }))
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "キャンセル" })
  )
  expect(details).toHaveValue('{"部門":')
  fireEvent.change(details, { target: { value: '{"部門":"制作部"}' } })
  expect(details).toBeValid()
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  await waitFor(() => expect(screen.queryByText("未保存")).not.toBeInTheDocument())
  expect((await server.request<Invoice>("GET", "/api/invoices/4")).data.details).toEqual({
    部門: "制作部",
  })
})

test("独自スキーマが請求先を抽出しなくても、支払う会社を選んで照合できる", async () => {
  const server = await startServer()
  const { data, schema } = await server.request<Invoice>("GET", "/api/invoices/1")
  delete data.recipient
  delete schema.properties.recipient
  const { folder } = server
  await server.request("POST", "/api/source", { folder })
  const { files } = await server.request<{ files: { path: string; digest: string }[] }>(
    "POST",
    "/api/source/files",
    { folder, path: "請求書4.pdf" }
  )
  await server.request("POST", "/api/import", {
    ...{ folder, path: files[0]?.path, digest: files[0]?.digest, mode: "json" },
    extracted: JSON.stringify(data),
    schema: JSON.stringify({ ...schema, required: [], additionalProperties: true }),
  })

  const user = await openDesk("/invoices/4")
  expect(screen.getByText(/請求書の宛名がないため、請求先を決められません。/)).toBeInTheDocument()
  const field = screen.getByLabelText("請求先")
  expect(field).toHaveAccessibleDescription("取り込み時の宛名　記載なし")
  await user.selectOptions(field, "架空商事株式会社")
  expect(await screen.findByText("顧客マスターと一致")).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "下書き保存" }))
  await screen.findByText("下書きを保存しました。")
  expect(await server.request<Invoice>("GET", "/api/invoices/4")).toMatchObject({
    client_name: "架空商事株式会社",
    data: { recipient: "架空商事株式会社" },
  })
})

test("途中でサーバーに届かなくなったら止め、残りのPDFから再開できる", async () => {
  const server = await startServer()
  const { user, area } = await openImport(server.folder)
  await user.click(area.getByRole("tab", { name: "パスで指定" }))
  await user.click(area.getByRole("button", { name: "PDFを探す" }))
  await area.findByText("取り込めるPDF 5件")
  server.breakNext("/api/import", 2)
  await user.click(area.getByRole("button", { name: "5件を取り込む" }))
  expect(await area.findByRole("alert")).toHaveTextContent("サーバーに接続できません。")
  expect(area.getByText(/^新規 \d件 登録済み \d件 未処理 3件$/)).toBeInTheDocument()
  expect(server.sent.filter((line) => line === "POST /api/import")).toHaveLength(3)
  await user.click(area.getByRole("button", { name: "3件を取り込む" }))
  await noDialog()
  expect(listed()).toHaveLength(5)
})

test("一覧からのみ取り込みを開始し、詳細へのドロップでは編集中の内容を保つ", async () => {
  const server = await startServer()
  await server.request("POST", "/api/source", { folder: server.folder })
  const user = await openDesk()
  const transfer = {
    types: ["Files"],
    items: [],
    files: [await pick(join(server.folder, "請求書4.pdf"))],
  }
  fireEvent.dragOver(document.body, { dataTransfer: transfer })
  expect(screen.getByText("PDFやフォルダをドロップ")).toBeInTheDocument()
  fireEvent.drop(document.body, { dataTransfer: transfer })
  expect(screen.queryByText("PDFやフォルダをドロップ")).not.toBeInTheDocument()
  const area = await dialog("PDFを取り込む")
  await area.findByText("取り込めるPDF 1件")
  await user.click(area.getByRole("button", { name: "キャンセル" }))
  await noDialog()

  await user.click(screen.getByRole("link", { name: "有限会社みほん" }))
  await user.type(await screen.findByLabelText("請求番号"), "X")
  expect(screen.queryByRole("button", { name: "PDFを取り込む" })).not.toBeInTheDocument()
  expect(fireEvent.drop(document.body, { dataTransfer: transfer })).toBe(false)
  expect(screen.getByLabelText("請求番号")).toHaveValue("M-0002X")
  expect(screen.getByText("未保存")).toBeInTheDocument()
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
})
