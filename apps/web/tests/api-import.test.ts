/** 原本フォルダの照合、PDFの取り込み、AIの追加読取。 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"

import { Store } from "@invoice/core/store"
import {
  ValidationError,
  type Destinations,
  type Invoice,
  type Listing,
  type ReadingResult,
  type SourceFile,
} from "@invoice/schemas"
import { expect, onTestFinished, test, vi } from "vitest"

import {
  DEMO_JSON,
  DEMO_PDF,
  entryOf,
  extract,
  MASKED_PDF,
  sha256,
  startApi,
  temporaryFolder,
  type Imported,
} from "./api"

/** 次の描画だけを、release を呼ぶまで止める。その間に始まったほかの描画は、そのまま進む。 */
function holdRendering() {
  const command = join(temporaryFolder(), "pdftoppm")
  const { PATH } = process.env
  const script = `#!/bin/sh
PATH='${PATH}'
if mkdir "$0.held" 2>/dev/null; then
  for _ in $(seq 1000); do [ -e "$0.go" ] && break; sleep 0.01; done
fi
exec pdftoppm "$@"
`
  writeFileSync(command, script, { mode: 0o700 })
  vi.stubEnv("PATH", `${dirname(command)}:${PATH}`)
  onTestFinished(() => void vi.unstubAllEnvs())
  return {
    held: () => vi.waitUntil(() => existsSync(`${command}.held`)),
    release: () => writeFileSync(`${command}.go`, ""),
  }
}

test("手入力で取り込んだ請求書を、一覧・詳細・原本の画像で返す", async () => {
  const { answer, get, importPdf, refusal, resolvePdf, send, source } = startApi()
  const id = await importPdf("請求書.pdf")
  const copy = await resolvePdf("copy.pdf")
  expect(await answer(200, "POST", "/api/import", copy)).toEqual({ id, created: false })

  const { invoices } = await get<Listing>("/api/invoices")
  expect(invoices).toMatchObject([{ id, filename: "請求書.pdf" }])

  const path = `/api/invoices/${id}`
  const invoice = await get<Invoice>(path)
  expect(invoice).toMatchObject({
    status: "draft",
    pages: 1,
    provider: "手入力",
    source_path: join(source, "請求書.pdf"),
    source_error: null,
    extracted: invoice.data,
  })
  expect(invoice.data.total).toBeNull()

  const page = await send("GET", `${path}/pages/1`)
  expect(page.status).toBe(200)
  expect(page.headers.get("Content-Type")).toBe("image/png")
  const image = Buffer.from(await page.arrayBuffer())
  expect(image.subarray(0, 8).toString("latin1")).toBe("\x89PNG\r\n\x1a\n")
  for (const missing of ["0", "2"]) await refusal(404, "GET", `${path}/pages/${missing}`)

  // 画像のURLも、別の台帳で起動し直したサーバーからは表示しない。
  expect((await send("GET", `${path}/pages/1?ledger=demo`)).status).toBe(200)
  const stale = await refusal(409, "GET", `${path}/pages/1?ledger=normal`)
  expect(stale).toContain("台帳が切り替わって")

  rmSync(join(source, "請求書.pdf"))
  const missing = await get<Invoice>(path)
  expect(missing.source_error).toContain("移動・削除")
  expect(missing.data).toEqual(invoice.data)
  expect(await refusal(400, "GET", `${path}/pages/1`)).toContain("移動・削除")
})

test("切り替わる前の画面から、別の台帳に書き込ませず、別のAIにも送らせない", async () => {
  const { refusal, resolvePdf, store } = startApi()
  const pdf = await resolvePdf("demo.pdf")
  for (const [body, headers] of [
    [pdf, { "X-Invoice-Ledger": "normal" }],
    [{ ...pdf, mode: "ai", provider: "Claude" }, {}],
    [{ ...pdf, mode: "ai" }, {}],
  ] as const) {
    expect(await refusal(409, "POST", "/api/import", body, headers)).toContain("再読み込み")
  }
  expect(extract).not.toHaveBeenCalled()
  expect(store.summaries()).toEqual([])
})

test("AIで読み取って取り込む。同時に送っても、同じPDFは1回しかAIに渡さない", async () => {
  const { answer, desk, get, resolvePdf, send } = startApi()
  const pdf = await resolvePdf("請求書.pdf", MASKED_PDF)
  const data = JSON.parse(DEMO_JSON)
  extract.mockResolvedValue(data)
  const body = { ...pdf, mode: "ai", provider: desk.settings.provider_label }
  const responses = await Promise.all([1, 2, 3].map(() => send("POST", "/api/import", body)))
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 200, 201])
  expect(extract).toHaveBeenCalledOnce()
  // AIに渡すのは、描画したページの画像とスキーマだけ。原本の場所や名前は渡さない。
  const [pages = [], ...others] = extract.mock.calls[0] ?? []
  expect(pages.map((page) => page.toString("latin1", 1, 4))).toEqual(["PNG", "PNG"])
  expect(JSON.stringify(others)).not.toContain("請求書.pdf")

  const { invoices } = await get<Listing>("/api/invoices")
  expect(invoices).toMatchObject([{ provider: "ChatGPT / Codex", status: "draft" }])
  const { id } = await answer<Imported>(200, "POST", "/api/import", body)
  expect((await get<Invoice>(`/api/invoices/${id}`)).extracted).toEqual(data)
})

test("AIの読み取りに失敗したら、何も登録せずに理由を返す", async () => {
  const { answer, desk, refusal, resolvePdf, store } = startApi()
  const pdf = await resolvePdf("請求書.pdf")
  const body = { ...pdf, mode: "ai", provider: desk.settings.provider_label }
  extract.mockRejectedValueOnce(new Error("接続に失敗 sk-0012345"))
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  expect(await refusal(500, "POST", "/api/import", body)).toBe("処理に失敗しました。")
  expect(log.mock.calls.flat().join("\n")).not.toContain("0012345")
  log.mockRestore()
  extract.mockResolvedValueOnce({ total: 1 })
  expect(await refusal(400, "POST", "/api/import", body)).toContain("指定スキーマに合いません")
  expect(store.summaries()).toEqual([])
  // 失敗した後も、次の取り込みは進められる。
  await answer(201, "POST", "/api/import", pdf)
})

test("追加読取は表示中の送信先だけに送り、編集中の値を変えない", async () => {
  const { desk, get, importPdf, post, refusal } = startApi()
  const url = `/api/invoices/${await importPdf("追加　読取.pdf")}`
  const original = await get<Invoice>(url)
  const data = { ...original.data, total: 12345 }
  extract.mockResolvedValue(data)
  const provider = desk.settings.provider_label
  for (const body of [{ provider: "Claude" }, { provider, model: "" }, {}]) {
    await refusal(400, "POST", `${url}/compare`, body)
  }
  expect(extract).not.toHaveBeenCalled()
  const result = await post<Invoice>(`${url}/compare`, { provider })
  expect(extract).toHaveBeenCalledOnce()
  expect(result.readings).toEqual({ "ChatGPT / Codex": data })
  expect(result.data).toEqual(original.data)
  await refusal(404, "POST", "/api/invoices/99/compare", { provider })
})

test("複数の追加読取は、確認した送信先だけに送る", async () => {
  const { desk, get, importPdf, post, refusal } = startApi()
  const first = await importPdf("一.pdf")
  const second = await importPdf("二.pdf", MASKED_PDF)
  desk.settings = desk.settings.with({ model: "example" })
  const listing = await get<Destinations>("/api/providers")
  expect(listing).toEqual({
    configured: "ChatGPT / Codex · example",
    providers: ["ChatGPT / Codex · example", "Claude", "Antigravity / CLI"],
  })
  const { configured } = listing
  const body = {
    ids: [first, second, first],
    providers: ["Claude", configured],
    configured,
    confirmed: true,
  }
  for (const [change, status] of [
    [{ confirmed: false }, 400],
    [{ confirmed: 1 }, 400],
    [{ ids: [] }, 400],
    [{ ids: [String(first)] }, 400],
    [{ ids: [true] }, 400],
    [{ ids: [1.5] }, 400],
    [{ ids: [2 ** 53] }, 400],
    [{ ids: first }, 400],
    [{ providers: [] }, 400],
    [{ providers: "Claude" }, 400],
    [{ providers: [1] }, 400],
    [{ provider: "Claude" }, 400],
    [{ configured: undefined }, 400],
    // 画面を開いた後に設定が変わった場合は、別の送信先も含めて止める。
    [{ configured: "ChatGPT / Codex" }, 409],
    [{ providers: ["Claude", "ChatGPT / Codex"] }, 409],
  ] as const) {
    const reason = await refusal(status, "POST", "/api/compare", { ...body, ...change })
    expect(reason, JSON.stringify(change)).not.toBe("")
  }
  expect(extract).not.toHaveBeenCalled()

  const before = await get<Invoice>(`/api/invoices/${first}`)
  const reading = { ...before.data, total: 500 }
  extract.mockResolvedValue(reading)
  extract.mockResolvedValueOnce(reading).mockRejectedValueOnce(new ValidationError("読取に失敗"))
  const { results } = await post<{ results: ReadingResult[] }>("/api/compare", body)
  expect(extract.mock.calls.map(([, , { provider, model }]) => [provider, model])).toEqual([
    ["claude", ""],
    ["claude", ""],
    ["chatgpt", "example"],
    ["chatgpt", "example"],
  ])
  expect(results).toEqual([
    { id: first, provider: "Claude", error: null },
    { id: second, provider: "Claude", error: "読取に失敗" },
    { id: first, provider: configured, error: null },
    { id: second, provider: configured, error: null },
  ])
  const after = await get<Invoice>(`/api/invoices/${first}`)
  expect(Object.keys(after.readings)).toEqual([configured, "Claude"])
  expect([after.data, after.revision]).toEqual([before.data, before.revision])
  const missing = await post<{ results: ReadingResult[] }>("/api/compare", { ...body, ids: [999] })
  expect(missing.results.map(({ error }) => error)).toEqual([
    "指定されたデータが見つかりません。",
    "指定されたデータが見つかりません。",
  ])
})

test("JSONの取り込みは、渡された値とスキーマをそのまま使う", async () => {
  const { answer, desk, get, post, refusal, resolvePdf, store } = startApi()
  const data = JSON.parse(DEMO_JSON)
  const schema = JSON.parse(readFileSync(desk.settings.schema_file, "utf8"))
  schema.properties.cost_center = { title: "部門", type: "string" }
  schema.required.push("cost_center")
  const body = { ...(await resolvePdf("請求書.pdf")), mode: "json" }
  const custom = { ...body, schema: JSON.stringify(schema) }
  const extracted = JSON.stringify(data)
  for (const [change, message] of [
    [body, "内容を指定"],
    [{ ...body, extracted: data }, "文字列"],
    [{ ...body, extracted, schema }, "文字列"],
    [{ ...body, extracted: "{" }, "JSONを読み込めません"],
    [{ ...body, extracted: "[]" }, "JSONオブジェクト"],
    [{ ...body, extracted: '{"total": 1}' }, "指定スキーマに合いません"],
    [{ ...custom, extracted }, "指定スキーマに合いません"],
    [{ ...custom, extracted, schema: "{}" }, "ルート"],
    [{ ...body, extracted, mode: "manual" }, "読み込む場合だけ"],
    [{ ...custom, mode: "manual" }, "指定スキーマに合いません"],
  ] as const) {
    expect(await refusal(400, "POST", "/api/import", change)).toContain(message)
  }
  expect(store.summaries()).toEqual([])

  data.cost_center = "経理"
  const supplied = { ...custom, extracted: JSON.stringify(data) }
  const { id } = await answer<Imported>(201, "POST", "/api/import", supplied)
  expect(extract).not.toHaveBeenCalled()
  const invoice = await get<Invoice>(`/api/invoices/${id}`)
  expect(invoice).toMatchObject({ provider: "JSON取込", status: "draft" })
  expect(invoice.extracted).toEqual(data)
  expect(invoice.schema).toEqual(schema)

  // 登録済みのPDFにJSONを指定しても、編集中の内容は置き換えない。
  const again = { ...custom, extracted: JSON.stringify({ ...data, total: 1 }) }
  expect(await post("/api/import", again)).toEqual({ id, created: false })
  expect(await get(`/api/invoices/${id}`)).toEqual(invoice)
})

test("原本フォルダのPDFをパスで一覧し、登録済みの番号を添える", async () => {
  const { answer, importPdf, refusal, root, source } = startApi()
  const id = await importPdf("取引先/一.pdf")
  copyFileSync(MASKED_PDF, join(source, "取引先/二.pdf"))
  writeFileSync(join(source, "破損.pdf"), "not a PDF")
  const body = { folder: source, path: "取引先" }
  const list = async (change = {}) => {
    const request = { ...body, ...change }
    const { files } = await answer<{ files: SourceFile[] }>(
      200,
      "POST",
      "/api/source/files",
      request
    )
    return files
  }
  const files = await list()
  expect(files).toMatchObject([
    { relative: "取引先/一.pdf", id },
    { relative: "取引先/二.pdf", id: null },
  ])
  const everything = await list({ path: "" })
  expect(everything).toHaveLength(3)
  expect(everything[2]).toEqual({
    relative: "破損.pdf",
    error: expect.stringContaining("認識できません"),
    id: null,
  })

  // 一覧で得たパスと照合値だけで、選択した原本と同じ登録手順に進める。
  const [, chosen] = files
  if (!chosen || chosen.error !== undefined) throw new Error("一覧にPDFがありません。")
  const { path, digest } = chosen
  const request = { folder: source, path, digest, mode: "manual" }
  expect(await answer(201, "POST", "/api/import", request)).toMatchObject({ created: true })

  for (const outside of ["../demo.sqlite3", root, "/etc", "不足", 1]) {
    const change = { ...body, path: outside }
    const reason = await refusal(400, "POST", "/api/source/files", change)
    expect(reason, String(outside)).toContain("原本フォルダの中")
  }
  const stale = await refusal(409, "POST", "/api/source/files", { ...body, folder: root })
  expect(stale).toContain("変更されています")
})

test("原本フォルダを変えたら、変更前の画面の要求と、フォルダの外のPDFを拒む", async () => {
  const { get, post, refusal, resolvePdf, root, setSource, store } = startApi()
  const relative = "顧客/請求書.pdf"
  const original = await resolvePdf(relative)
  const entries = [entryOf(relative, original.path)]
  const replacement = join(root, "新しい原本")
  mkdirSync(replacement)
  const { folder } = await setSource(replacement)
  expect(await get("/api/source")).toEqual({ folder })

  const stale = { folder: original.folder, entries }
  const changed = "変更されています"
  expect(await refusal(409, "POST", "/api/source/resolve", stale)).toContain(changed)
  expect(await refusal(409, "POST", "/api/import", original)).toContain(changed)
  const outside = await refusal(400, "POST", "/api/import", { ...original, folder })
  expect(outside).toContain("元のPDFを開けません")
  expect(await post("/api/source/resolve", { folder, entries })).toEqual({
    files: [{ relative, error: expect.stringContaining("見つかりません") }],
  })
  expect(store.summaries()).toEqual([])
})

test("原本フォルダがリンクに差し替えられたら、照合も取り込みもしない", async () => {
  const { refusal, resolvePdf, root, source, store } = startApi()
  const original = await resolvePdf("請求書.pdf")
  const entries = [entryOf("請求書.pdf", original.path)]
  const moved = join(root, "moved")
  renameSync(source, moved)
  symlinkSync(moved, source)
  const resolve = { folder: source, entries }
  expect(await refusal(409, "POST", "/api/source/resolve", resolve)).toContain("移動しています")
  expect(await refusal(409, "POST", "/api/import", original)).toContain("移動しています")
  expect(store.summaries()).toEqual([])
})

test("照合した後に変更・削除されたPDFは取り込まない", async () => {
  const { refusal, resolvePdf, store } = startApi()
  const original = await resolvePdf("請求書.pdf")
  copyFileSync(MASKED_PDF, original.path)
  expect(await refusal(400, "POST", "/api/import", original)).toContain("内容が変わって")
  const broken = "not a PDF"
  writeFileSync(original.path, broken)
  const claimed = { ...original, digest: sha256(broken) }
  expect(await refusal(400, "POST", "/api/import", claimed)).toContain("内容が変わって")
  rmSync(original.path)
  expect(await refusal(400, "POST", "/api/import", original)).toContain("移動・削除")
  expect(store.summaries()).toEqual([])
})

test("ページを描画している間も、一覧と別の請求書に応答する", async () => {
  const { answer, get, importPdf, resolvePdf, send } = startApi()
  const other = await importPdf("別の請求書.pdf")
  const pdf = await resolvePdf("複数ページ.pdf", MASKED_PDF)
  const { held, release } = holdRendering()
  const finished = vi.fn()
  const importing = answer<Imported>(201, "POST", "/api/import", pdf).finally(finished)
  await held()

  const { invoices } = await get<Listing>("/api/invoices")
  expect(invoices.map(({ id }) => id)).toEqual([other])
  expect((await get<Invoice>(`/api/invoices/${other}`)).source_error).toBeNull()
  expect((await send("GET", `/api/invoices/${other}/pages/1`)).status).toBe(200)
  expect(finished).not.toHaveBeenCalled()

  release()
  const { id } = await importing
  expect(await get<Invoice>(`/api/invoices/${id}`)).toMatchObject({ pages: 2, status: "draft" })
})

test("描画している間に差し替えられたPDFは取り込まない", async () => {
  const { answer, refusal, resolvePdf, store } = startApi()
  const pdf = await resolvePdf("請求書.pdf")
  const { held, release } = holdRendering()
  const importing = refusal(400, "POST", "/api/import", pdf)
  await held()
  copyFileSync(MASKED_PDF, pdf.path)
  release()
  expect(await importing).toContain("内容が変わって")
  expect(store.summaries()).toEqual([])
  // 失敗した後も、元に戻せば取り込める。
  copyFileSync(DEMO_PDF, pdf.path)
  await answer(201, "POST", "/api/import", pdf)
})

test("取り込むPDFは、照合で得た絶対パスのまま指定する", async () => {
  const { refusal, resolvePdf, source, store } = startApi()
  const original = await resolvePdf("請求書.pdf")
  for (const path of [
    `${source}/./請求書.pdf`,
    `${source}//請求書.pdf`,
    `${source}/../請求書/請求書.pdf`,
    `${source}/請求書.pdf/`,
    "請求書.pdf",
    "",
    1,
  ]) {
    const reason = await refusal(400, "POST", "/api/import", { ...original, path })
    expect(reason, String(path)).toContain("原本を照合")
  }
  const digest = await refusal(400, "POST", "/api/import", { ...original, digest: null })
  expect(digest).toContain("原本を照合")
  expect(store.summaries()).toEqual([])
})

test("フォルダの参照は、通常のフォルダだけを示し、設定を変えない", async () => {
  const { get, post, refusal, setSource, source } = startApi()
  await setSource(source)
  const child = join(source, "請求書")
  mkdirSync(child)
  mkdirSync(join(source, ".非表示"))
  symlinkSync(child, join(source, "link"))
  copyFileSync(DEMO_PDF, join(source, "紙面.pdf"))

  expect(await post("/api/source/browse", { folder: source })).toEqual({
    folder: source,
    parent: dirname(source),
    children: [{ name: "請求書", path: child }],
  })
  vi.stubEnv("HOME", child)
  onTestFinished(() => void vi.unstubAllEnvs())
  const home = { folder: child, parent: source, children: [] }
  expect(await post("/api/source/browse", { folder: "" })).toEqual(home)
  expect(await post("/api/source/browse", {})).toEqual(home)
  expect(await refusal(400, "POST", "/api/source/browse", { folder: "." })).toContain("絶対パス")
  expect(await get("/api/source")).toEqual({ folder: source })
})

test("検証用の原本と請求書は、検証用の台帳だけに残る", async () => {
  const { get, importPdf, root, source, store } = startApi()
  expect(await get("/api/source")).toEqual({ folder: "" })
  await importPdf("demo.pdf")
  const saved = new Store(store.path, { demo: true })
  const normal = new Store(join(root, "normal.sqlite3"))
  expect(saved.sourceDir()).toBe(source)
  expect(saved.summaries()).toMatchObject([{ filename: "demo.pdf" }])
  expect(normal.sourceDir()).toBe("")
  expect(normal.summaries()).toEqual([])
  const other = join(root, "通常原本")
  mkdirSync(other)
  normal.setSourceDir(other)
  expect(await get("/api/source")).toEqual({ folder: source })
})
