import type {
  Batch,
  BatchHistory,
  BatchPreview,
  BatchRequest,
  Client,
  Customer,
  CustomerPreview,
  Destinations,
  Draft,
  FolderListing,
  ImportMethod,
  Invoice,
  Listing,
  PdfEntry,
  ReadingResult,
  Review,
  SourceFile,
  Status,
} from "@invoice/schemas"

const JSON_LIMIT = 256 * 1024

export class ApiError extends Error {
  constructor(
    message: string,
    /** HTTPステータス。サーバーに届かなかった場合は0。 */
    readonly status: number
  ) {
    super(message)
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "処理に失敗しました。"
}

// 最初に開いた台帳。以後の要求に必ず付け、別の台帳で起動し直したサーバーに拒否させる。
let ledger: "demo" | "normal" | null = null

function withLedger(url: string): string {
  return ledger ? `${url}?ledger=${ledger}` : url
}

async function call<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set("X-Invoice-Request", "1")
  if (ledger) headers.set("X-Invoice-Ledger", ledger)
  let response: Response
  try {
    response = await fetch(url, { ...init, headers })
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiError("サーバーに接続できません。請求書デスクの起動状態を確認してください。", 0)
  }
  let result: unknown
  try {
    result = await response.json()
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiError("応答を読み込めません。画面を更新してください。", response.status)
  }
  if (!response.ok) {
    const message = (result as { error?: string } | null)?.error
    throw new ApiError(message || "処理に失敗しました。", response.status)
  }
  return result as T
}

function send<T>(method: "POST" | "PUT", url: string, data: unknown, signal?: AbortSignal) {
  const body = new Blob([JSON.stringify(data)], { type: "application/json" })
  if (body.size > JSON_LIMIT) {
    return Promise.reject(new ApiError("入力データは256 KiB以内にしてください。", 0))
  }
  return call<T>(url, {
    method,
    body,
    signal,
    headers: { "Content-Type": "application/json" },
  })
}

function sendCsv<T>(url: string, body: ArrayBuffer) {
  return call<T>(url, { method: "POST", body, headers: { "Content-Type": "text/csv" } })
}

export const api = {
  async invoices(): Promise<Listing> {
    const result = await call<Listing>("/api/invoices")
    ledger ??= result.demo ? "demo" : "normal"
    return result
  },
  invoice: (id: number) => call<Invoice>(`/api/invoices/${id}`),
  review: (id: number, revision: number, draft: Draft, signal?: AbortSignal) =>
    send<Review>("POST", `/api/invoices/${id}/review`, { revision, ...draft }, signal),
  save: (id: number, revision: number, draft: Draft, approve: boolean) =>
    send<Invoice>("PUT", `/api/invoices/${id}`, { revision, ...draft, approve }),
  /** 保存済みの内容のまま状態だけを変える。振込もファイルの作成も行わない。 */
  setStatus: (id: number, revision: number, status: Status) =>
    send<Invoice>("POST", `/api/invoices/${id}/status`, { revision, status }),

  providers: () => call<Destinations>("/api/providers"),
  compare: (id: number, provider: string, configured: string) =>
    send<{ results: ReadingResult[] }>("POST", "/api/compare", {
      ids: [id],
      providers: [provider],
      configured,
      confirmed: true,
    }).then(({ results }) => {
      const failure = results.find((result) => result.error)
      if (failure?.error) throw new ApiError(failure.error, 200)
    }),

  source: () => call<{ folder: string }>("/api/source"),
  setSource: (folder: string) => send<{ folder: string }>("POST", "/api/source", { folder }),
  browse: (folder: string) => send<FolderListing>("POST", "/api/source/browse", { folder }),
  resolve: (folder: string, entries: PdfEntry[]) =>
    send<{ files: SourceFile[] }>("POST", "/api/source/resolve", { folder, entries }),
  listFiles: (folder: string, path: string) =>
    send<{ files: SourceFile[] }>("POST", "/api/source/files", { folder, path }),
  importPdf: (
    folder: string,
    file: { path: string; digest: string },
    method: ImportMethod,
    schema: string | null
  ) =>
    send<{ id: number; created: boolean }>("POST", "/api/import", {
      folder,
      path: file.path,
      digest: file.digest,
      ...method,
      ...(schema === null ? {} : { schema }),
    }),

  createClient: ({ name, aliases, sender }: Omit<Client, "id" | "revision">) =>
    send<Client>("POST", "/api/clients", { name, aliases, sender }),
  updateClient: ({ id, name, aliases, sender, revision }: Client) =>
    send<Client>("PUT", `/api/clients/${id}`, { name, aliases, sender, revision }),

  customers: (clientId: number) =>
    call<{ customers: Customer[] }>(`/api/customers?client_id=${clientId}`),
  previewCustomers: (csv: ArrayBuffer, clientId: number) =>
    sendCsv<CustomerPreview>(`/api/customers/preview?client_id=${clientId}`, csv),
  replaceCustomers: (csv: ArrayBuffer, version: number, clientId: number) =>
    sendCsv<CustomerPreview>(`/api/customers?version=${version}&client_id=${clientId}`, csv),

  batches: () => call<{ history: BatchHistory[] }>("/api/batches"),
  previewBatch: (request: BatchRequest) =>
    send<BatchPreview>("POST", "/api/batches/preview", request),
  /** reexport は、過去に出力した請求書を含むことを画面で確かめた場合だけ true にする。 */
  createBatch: (request: BatchRequest, reexport: boolean) =>
    send<Batch>("POST", "/api/batches", {
      ...request,
      confirmed: true,
      ...(reexport && { allow_reexport: true }),
    }),
}

export const CUSTOMER_TEMPLATE_URL = "/api/customers/template"

export function pageUrl(id: number, page: number): string {
  return withLedger(`/api/invoices/${id}/pages/${page}`)
}

export function batchFileUrl(id: number): string {
  return withLedger(`/api/batches/${id}/file`)
}
