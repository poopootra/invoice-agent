/** 請求先と顧客マスターの設定、請求書の確認、全銀ファイルの作成、状態の変更。 */

import type {
  Batch,
  BatchHistory,
  BatchPreview,
  Client,
  Customer,
  CustomerPreview,
  Invoice,
  Listing,
  Review,
} from "@invoice/schemas"
import { expect, test } from "vitest"

import { CLIENT, DEMO_CSV, MASKED_PDF, SENDER, startApi } from "./api"

const TRANSFER_DATE = "2026-12-31"

test("請求先の設定を、版を確かめて保存する", async () => {
  const { addClient, get, put, refusal } = startApi()
  const created = await addClient(" 株式会社見本商事 ", {
    aliases: ["見本", " 見本 "],
    sender: null,
  })
  expect(created).toEqual({ id: 1, name: CLIENT, aliases: ["見本"], sender: null, revision: 1 })
  const path = "/api/clients/1"
  const values = { name: CLIENT, aliases: [], sender: SENDER }
  const updated = await put<Client>(path, { ...values, revision: 1 })
  expect(updated).toEqual({ id: 1, ...values, revision: 2 })
  expect((await get<Listing>("/api/invoices")).clients).toEqual([updated])

  const clients = "/api/clients"
  const other = { ...values, name: "別" }
  for (const [method, url, body, status, message] of [
    ["PUT", path, { ...values, revision: 1 }, 409, "変更されています"],
    ["PUT", path, values, 400, "登録項目"],
    ["PUT", path, { ...values, revision: 2, id: 1 }, 400, "登録項目"],
    ["PUT", "/api/clients/9", { ...values, revision: 1 }, 404, "見つかりません"],
    ["POST", clients, { ...values, revision: 1 }, 400, "登録項目"],
    ["POST", clients, { ...values, name: "㈱見本商事" }, 400, "重なっています"],
    ["POST", clients, { ...values, name: [] }, 400, "会社名"],
    ["POST", clients, { ...other, aliases: "別" }, 400, "別名"],
    ["POST", clients, { ...other, sender: { ...SENDER, bank_code: "0001" } }, 400, "0000を指定"],
  ] as const) {
    expect(await refusal(status, method, url, body)).toContain(message)
  }
  // 依頼人の設定は .env からではなく、請求先ごとに返す。
  expect(await get("/api/batches")).toEqual({ history: [], newline: "none" })
  expect((await get<Listing>("/api/invoices")).clients).toEqual([updated])
})

test("顧客マスターのCSVは、会社と確認したときの版を指定して置き換える", async () => {
  const { addClient, get, refusal, sendCsv } = startApi()
  const client = await addClient()
  const other = await addClient("別の会社")
  const url = `/api/customers?client_id=${client.id}`
  const previewUrl = `/api/customers/preview?client_id=${client.id}`
  const preview = await sendCsv<CustomerPreview>(previewUrl, DEMO_CSV)
  expect(preview).toMatchObject({ previous: 0, count: 3 })
  expect(await get(url)).toEqual({ customers: [] })

  const refuseCsv = (status: number, path: string, csv: Uint8Array = DEMO_CSV) =>
    refusal(status, "POST", path, csv, { "Content-Type": "text/csv" })
  for (const path of ["/api/customers/preview", "/api/customers?version=0", `${url}x&version=0`]) {
    expect(await refuseCsv(400, path), path).toContain("請求先を選択")
  }
  expect(await refusal(400, "GET", "/api/customers")).toContain("請求先を選択")
  await refuseCsv(404, "/api/customers/preview?client_id=99")
  await refusal(404, "GET", "/api/customers?client_id=99")
  expect(await refuseCsv(400, url)).toContain("先に確認")
  expect(await refusal(400, "POST", previewUrl, {})).toContain("リクエスト形式")

  const applyUrl = `/api/customers?version=${preview.version}&client_id=${client.id}`
  expect(await sendCsv(applyUrl, DEMO_CSV)).toEqual(preview)
  const { customers } = await get<{ customers: Customer[] }>(url)
  expect(customers.map(({ customer_id }) => customer_id)).toEqual([
    "DEMO-001",
    "DEMO-002",
    "DEMO-003",
  ])
  expect(customers[0]?.account_number).toBe("0012345")
  expect(customers[0]).not.toHaveProperty("client_id")
  expect(await get(`/api/customers?client_id=${other.id}`)).toEqual({ customers: [] })

  const changed = DEMO_CSV.toString().replace("株式会社あおば映像", "株式会社テスト映像")
  expect(await refuseCsv(400, applyUrl, Buffer.from(changed))).toContain("プレビューをやり直")
  expect(await get(url)).toEqual({ customers })
})

test("確認した請求書だけを全銀ファイルにし、再出力は明示したときだけ行う", async () => {
  const { addClient, answer, desk, get, importPdf, post, put, refusal, send, sendCsv } = startApi()
  const client = await addClient()
  const target = `client_id=${client.id}`
  const master = await sendCsv<CustomerPreview>(`/api/customers/preview?${target}`, DEMO_CSV)
  await sendCsv(`/api/customers?version=${master.version}&${target}`, DEMO_CSV)
  const id = await importPdf("demo.pdf")
  const path = `/api/invoices/${id}`
  const draft = await get<Invoice>(path)
  expect([draft.client_id, draft.client_name]).toEqual([null, null])
  expect(draft.fields[0]).toBe("recipient")

  const data = {
    ...draft.data,
    recipient: `${CLIENT} 御中`,
    issuer: "株式会社あおば映像",
    invoice_number: "DEMO-01",
    issued_on: "2026-12-01",
    subtotal: 1000,
    tax: 100,
    total: 1100,
    bank_code: "0000",
    branch_code: "001",
    account_type: "1",
    account_number: "12345",
    account_holder_kana: "カ）アオバ エイゾウ",
  }
  const edit = { revision: draft.revision, data, amount: 1100, memo: "" }
  const review = await post<Review>(`${path}/review`, edit)
  expect(review.issues).toEqual([])
  expect(review.match.status).toBe("normalized")
  expect([review.client_id, review.client_name]).toEqual([client.id, CLIENT])
  expect(await get(path)).toEqual(draft)
  const unknown = { ...edit, data: { ...data, recipient: "未登録の会社" } }
  expect((await post<Review>(`${path}/review`, unknown)).client_id).toBeNull()
  const unassigned = await refusal(400, "PUT", path, { ...unknown, approve: true })
  expect(unassigned).toContain("請求先が未登録")

  const request = {
    items: [{ id, revision: draft.revision }],
    client_id: client.id,
    client_revision: client.revision,
    sender: client.sender,
    transfer_date: TRANSFER_DATE,
  }
  await refusal(409, "POST", "/api/batches/preview", request)
  const approval = { ...edit, approve: true }
  const approved = await put<Invoice>(path, approval)
  expect([approved.status, approved.client_id]).toEqual(["approved", client.id])
  await refusal(409, "PUT", path, approval)

  const otherPath = `/api/invoices/${await importPdf("second.pdf", MASKED_PDF)}`
  const unselected = await put<Invoice>(otherPath, {
    ...approval,
    revision: (await get<Invoice>(otherPath)).revision,
    amount: 2200,
    data: { ...data, invoice_number: "DEMO-02", subtotal: 2000, tax: 200, total: 2200 },
  })
  expect(unselected.status).toBe("approved")

  request.items = [{ id, revision: approved.revision }]
  const preview = await post<BatchPreview>("/api/batches/preview", request)
  expect(preview).toMatchObject({ count: 1, total: 1100, reexport_count: 0 })
  expect(preview.transfers).toMatchObject([
    { account_number: "0012345", account_holder_kana: "ｶ)ｱｵﾊﾞｴｲｿﾞｳ" },
  ])
  // 改行の有無は、画面からではなく設定で決まる。
  const { settings } = desk
  desk.settings = settings.with({ newline: "crlf" })
  const separated = await post<BatchPreview>("/api/batches/preview", request)
  expect([preview.bytes, separated.bytes]).toEqual([480, 488])
  desk.settings = settings
  const confirmed = { ...request, confirmed: true }
  for (const [body, status] of [
    [request, 400],
    [{ ...request, confirmed: "true" }, 400],
    [{ ...confirmed, client_id: null }, 400],
    [{ ...confirmed, client_revision: null }, 400],
    [{ ...confirmed, client_revision: client.revision + 1 }, 409],
    [{ ...confirmed, client_id: 99 }, 404],
    [{ ...confirmed, sender: { ...SENDER, name_kana: "ﾍﾞﾂ" } }, 400],
    [{ ...confirmed, items: [{ id, revision: approved.revision - 1 }] }, 409],
  ] as const) {
    await refusal(status, "POST", "/api/batches", body)
  }
  expect(await get("/api/batches")).toEqual({ history: [], newline: "none" })

  const batch = await answer<Batch>(201, "POST", "/api/batches", confirmed)
  const exported = await get<Invoice>(path)
  expect([exported.status, exported.batch_id]).toEqual(["exported", batch.id])
  expect(await get(otherPath)).toEqual(unselected)

  const filename = `TEST-zengin-${TRANSFER_DATE}-${batch.id}.dat`
  const file = await send("GET", `/api/batches/${batch.id}/file`)
  expect(file.status).toBe(200)
  expect(file.headers.get("Content-Type")).toBe("application/octet-stream")
  expect(file.headers.get("Content-Disposition")).toBe(`attachment; filename="${filename}"`)
  const content = Buffer.from(await file.arrayBuffer())
  expect(content).toHaveLength(preview.bytes)
  expect([0, 120, 240, 360].map((at) => content.toString("latin1", at, at + 1))).toEqual([
    "1",
    "2",
    "8",
    "9",
  ])
  expect(content.toString("latin1", 200, 210)).toBe("0000001100")
  expect(content.toString("latin1", 240, 259)).toBe("8000001000000001100")

  expect(await refusal(409, "POST", "/api/batches", confirmed)).toContain("変更されています")
  const again = { ...request, items: [{ id, revision: exported.revision }] }
  for (const permission of [{}, { allow_reexport: "true" }, { allow_reexport: 1 }]) {
    const body = { ...again, ...permission, confirmed: true }
    expect(await refusal(409, "POST", "/api/batches", body)).toContain("再出力")
  }
  const { history } = await get<{ history: BatchHistory[] }>("/api/batches")
  expect(history).toEqual([
    {
      id: batch.id,
      transfer_date: TRANSFER_DATE,
      count: 1,
      total: 1100,
      created_at: expect.any(String),
      client_id: client.id,
      client_name: CLIENT,
      filename,
      invoices: [
        {
          id,
          issuer: data.issuer,
          invoice_number: "DEMO-01",
          filename: "demo.pdf",
          amount: 1100,
        },
      ],
    },
  ])

  const reexport = await post<BatchPreview>("/api/batches/preview", again)
  expect(reexport.reexport_count).toBe(1)
  await refusal(400, "POST", "/api/batches", { ...again, allow_reexport: true })
  const permitted = { ...again, allow_reexport: true, confirmed: true }
  const second = await answer<Batch>(201, "POST", "/api/batches", permitted)
  await refusal(409, "POST", "/api/batches", permitted)
  const latest = await get<{ history: BatchHistory[] }>("/api/batches")
  expect(latest.history.map((entry) => entry.id)).toEqual([second.id, batch.id])
  expect(latest.history[1]).toEqual(history[0])
  const kept = await send("GET", `/api/batches/${batch.id}/file`)
  expect(Buffer.from(await kept.arrayBuffer())).toEqual(content)
})

test("状態は、表示中の版を指定したときだけ変える", async () => {
  const { addClient, get, importPdf, post, refusal, store } = startApi()
  const client = await addClient()
  store.importCustomers(client.id, DEMO_CSV, 0)
  const path = `/api/invoices/${await importPdf("demo.pdf")}`
  const draft = await get<Invoice>(path)
  expect(draft).toMatchObject({ can_restore_exported: false, batch_id: null, transfer_date: null })

  const target = { revision: draft.revision, status: "paid" }
  for (const [body, status] of [
    [{}, 400],
    [{ status: "paid" }, 400],
    [{ ...target, amount: 1 }, 400],
    [{ ...target, status: [] }, 400],
    [{ ...target, status: "done" }, 400],
    [{ ...target, revision: true }, 400],
    [{ ...target, revision: 99 }, 409],
    [{ ...target, status: "draft" }, 409],
    [{ ...target, status: "exported" }, 409],
    [{ ...target, status: "approved" }, 400],
  ] as const) {
    const reason = await refusal(status, "POST", `${path}/status`, body)
    expect(reason, JSON.stringify(body)).not.toBe("")
  }
  await refusal(404, "POST", "/api/invoices/99/status", target)
  expect(await get(path)).toEqual(draft)

  const paid = await post<Invoice>(`${path}/status`, target)
  expect(paid).toEqual(await get(path))
  expect(paid).toMatchObject({ status: "paid", revision: draft.revision + 1, data: draft.data })
  await refusal(409, "POST", `${path}/status`, target)
  const { invoices } = await get<Listing>("/api/invoices")
  expect(invoices).toMatchObject([{ status: "paid", can_restore_exported: false }])
})
