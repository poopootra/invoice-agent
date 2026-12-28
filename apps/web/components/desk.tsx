"use client"

import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react"
import { browser } from "react-dom"
import type { Invoice, Listing, Status, Summary } from "@invoice/schemas"
import { UploadIcon } from "lucide-react"
import { toast } from "sonner"

import { BatchDialog } from "@/components/batch-dialog"
import { ClientsDialog } from "@/components/clients-dialog"
import { ConfirmProvider, DISCARD, useConfirm, useDismissConfirm } from "@/components/confirm"
import { CustomersDialog } from "@/components/customers-dialog"
import { DeskSidebar } from "@/components/desk-sidebar"
import { HistoryDialog } from "@/components/history-dialog"
import { ImportDialog } from "@/components/import-dialog"
import { InvoiceDetail, type Position } from "@/components/invoice-detail"
import { InvoiceList } from "@/components/invoice-list"
import { ReadDialog, type ReadTarget } from "@/components/read-dialog"
import { statusQuestion } from "@/components/status-menu"
import { RunningContext } from "@/components/task"
import { showError } from "@/components/toasts"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { api, ApiError } from "@/lib/api"
import { STATUS_LABELS } from "@/lib/format"
import {
  DEFAULT_VIEW,
  exportCheck,
  isMixed,
  rowNames,
  selectedRows,
  visibleRows,
  type Payer,
  type Selection,
} from "@/lib/list"
import { droppedFiles, type PickedFile } from "@/lib/pdf"
import { cn } from "@/lib/utils"

type Overlay =
  | { kind: "import"; dropped?: Promise<PickedFile[]> }
  | { kind: "customers"; clientId: number | null }
  | { kind: "clients"; clientId: number | null }
  | { kind: "history"; invoiceId: number | null }
  | { kind: "batch"; rows: Summary[]; payer: Payer }
  | { kind: "read"; targets: ReadTarget[] }

type Version = Pick<Invoice, "id" | "revision">

export function Desk() {
  use(browser("表示する画面と台帳の内容は、開いたURLとローカルのAPIで決まるため"))
  const running = useRef(0)
  return (
    <RunningContext value={running}>
      <TooltipProvider delayDuration={350}>
        <ConfirmProvider>
          <Workspace runningRef={running} />
        </ConfirmProvider>
      </TooltipProvider>
      <Toaster />
    </RunningContext>
  )
}

function routeId(): number | null {
  const id = /^\/invoices\/(\d+)$/.exec(window.location.pathname)?.[1]
  return id === undefined ? null : Number(id)
}

function Workspace({ runningRef }: { runningRef: RefObject<number> }) {
  const confirm = useConfirm()
  const dismissConfirm = useDismissConfirm()
  const [listing, setListing] = useState<Listing | null>(null)
  const [refreshing, setRefreshing] = useState(true)
  const [failed, setFailed] = useState(false)
  const [view, setView] = useState(DEFAULT_VIEW)
  const [selection, setSelection] = useState<Selection>(new Map())
  const [opened, setOpened] = useState<{
    invoice: Invoice
    turn: number
    approving: boolean
  } | null>(null)
  const [opening, setOpening] = useState(false)
  const [order, setOrder] = useState<number[] | null>(null)
  const [returnTo, setReturnTo] = useState<number | null>(null)
  const [overlay, setOverlay] = useState<Overlay | null>(null)
  const [dragging, setDragging] = useState(false)
  // 詳細では原本と入力欄を広く使えるよう、メニューを絵だけに畳んでおく。
  const [menu, setMenu] = useState({ list: window.innerWidth > 1000, detail: false })
  const selected = useRef(selection)
  const dirty = useRef(false)
  const leaving = useRef(false)
  const turn = useRef(0)
  const request = useRef(0)

  const rows = listing?.invoices ?? null
  const clients = listing?.clients ?? []
  const demo = listing?.demo ?? false
  const provider = listing?.provider ?? ""
  const current = opened?.invoice.id ?? null
  const currentRow = rows?.find((row) => row.id === current)
  const title = opened ? currentRow?.issuer || opened.invoice.filename : "請求書一覧"
  /** 開いている請求書か、絞り込んでいる請求先。 */
  const clientId = opened
    ? (currentRow ?? opened.invoice).client_id
    : view.client === "all"
      ? null
      : view.client

  function select(next: Selection) {
    selected.current = next
    setSelection(next)
  }

  /** 一覧を読み直し、選んだ後に変更された請求書を選択から外す。 */
  async function refresh(): Promise<Listing> {
    const number = ++request.current
    try {
      const result = await api.invoices()
      // 後から始めた読み込みの結果を、遅れて届いた古い結果で上書きしない。
      if (number !== request.current) return result
      setListing(result)
      setFailed(false)
      const kept = selectedRows(result.invoices, selected.current)
      if (kept.length !== selected.current.size) {
        select(new Map(kept.map((row) => [row.id, row.revision])))
        toast("変更された請求書を選択から外しました。", { id: "changed" })
      }
      return result
    } catch (error) {
      if (number === request.current) setFailed(true)
      throw error
    } finally {
      if (number === request.current) setRefreshing(false)
    }
  }

  /** この画面で変更した請求書は、新しい版にして選択を保つ。 */
  function follow({ id, revision }: Version) {
    if (selected.current.has(id)) select(new Map(selected.current).set(id, revision))
  }

  /** 読み込みに成功してから表示を切り替える。失敗したときは今の画面と入力を残す。 */
  async function open(id: number, push: boolean, approving = false): Promise<boolean> {
    const number = ++turn.current
    setOpening(true)
    try {
      const invoice = await api.invoice(id)
      if (number !== turn.current) return true
      if (push) window.history.pushState(null, "", `/invoices/${id}`)
      // 確認済みに変わって絞り込みから外れた行も、一覧へ戻るまでは元の順番に残す。
      if (!opened) setOrder(rows && visibleRows(rows, view).map((row) => row.id))
      setOpened({ invoice, turn: number, approving })
      window.scrollTo(0, 0)
      return true
    } catch (error) {
      if (number !== turn.current) return true
      const missing = error instanceof ApiError && error.status === 404
      showError(missing ? new Error("指定された請求書が見つかりません。") : error)
      return false
    } finally {
      if (number === turn.current) setOpening(false)
    }
  }

  function showList() {
    turn.current += 1
    setOpening(false)
    setReturnTo(current)
    setOpened(null)
    setOrder(null)
    window.scrollTo(0, 0)
  }

  /** URLが示す画面を開く。 */
  async function show(id: number | null) {
    if (id !== null && (await open(id, false))) return
    if (id !== null) window.history.replaceState(null, "", "/")
    showList()
  }

  async function load() {
    try {
      await refresh()
      const id = routeId()
      if (id !== null && !opened) await show(id)
    } catch (error) {
      showError(error)
    }
  }

  /** 実行中の処理と保存していない入力を確かめてから、別の画面へ移る。 */
  async function leave(): Promise<boolean> {
    if (runningRef.current > 0) {
      toast("処理が終わるまでお待ちください。")
      return false
    }
    return !dirty.current || (await confirm(DISCARD))
  }

  async function back() {
    if (!(await leave())) return
    window.history.pushState(null, "", "/")
    showList()
    refresh().catch(showError)
  }

  async function go(id: number, approving = false) {
    if (await leave()) await open(id, true, approving)
  }

  function openImport(dropped?: Promise<PickedFile[]>) {
    // 読み取りの失敗はダイアログの中で知らせる。
    dropped?.catch(() => {})
    setOverlay({ kind: "import", dropped })
  }

  /** 送信や出力の前に、選んだ時から変わっていないことを最新の一覧で確かめる。 */
  async function recheck(targets: Selection) {
    try {
      const { invoices, clients } = await refresh()
      const rows = selectedRows(invoices, targets)
      const chosen = selectedRows(invoices, selected.current)
      if (rows.length === targets.size) return { rows, chosen, clients }
      toast("選択した請求書が変更されました。一覧で金額と選択を再確認してください。", {
        id: "changed",
      })
    } catch (error) {
      showError(error)
    }
  }

  async function openBatch(targets: Selection) {
    const latest = await recheck(targets)
    if (!latest) return
    // 状態のメニューから1件だけ出力する時も、一覧で複数社を選んでいる間は進めない。
    if (targets !== selected.current && isMixed(latest.chosen)) {
      toast(
        "複数の請求先を選択中です。全銀出力は1社ずつのため、一覧で他社のチェックを外してください。"
      )
      return
    }
    const { payer, problem } = exportCheck(latest.rows, latest.clients)
    if (payer) setOverlay({ kind: "batch", rows: latest.rows, payer })
    else toast(problem)
  }

  async function openRead() {
    const latest = await recheck(selected.current)
    if (!latest) return
    const targets = latest.rows.map(({ id, filename, pages }) => ({ id, name: filename, pages }))
    setOverlay({ kind: "read", targets })
  }

  /** 一覧で選んだ状態に進める。確認と全銀ファイルの作成は、それぞれの画面で行う。 */
  async function changeStatus(row: Summary, status: Status) {
    if (status === "approved") return go(row.id, true)
    if (status === "exported" && row.status === "approved") {
      return openBatch(new Map([[row.id, row.revision]]))
    }
    const name = rowNames(rows ?? []).get(row.id)?.name
    if (!(await confirm(statusQuestion(row, status, name)))) return
    runningRef.current += 1
    try {
      follow(await api.setStatus(row.id, row.revision, status))
      toast(`「${row.issuer ?? row.filename}」を${STATUS_LABELS[status]}にしました。`)
    } catch (error) {
      showError(error)
    } finally {
      runningRef.current -= 1
    }
    await refresh().catch(showError)
  }

  const close = useCallback(() => setOverlay(null), [])
  const openClients = (clientId: number | null) => setOverlay({ kind: "clients", clientId })
  const markDirty = useCallback((value: boolean) => {
    dirty.current = value
  }, [])

  const start = useEffectEvent(load)
  const onPopState = useEffectEvent(async () => {
    const here = current === null ? "/" : `/invoices/${current}`
    if (leaving.current) {
      leaving.current = false
    } else if (runningRef.current > 0) {
      window.history.pushState(null, "", here)
      toast("処理が終わるまでお待ちください。")
      return
    } else if (dirty.current) {
      // URLだけ先に戻ってしまうため、確認が済むまで元に戻しておく。
      window.history.pushState(null, "", here)
      if (await confirm(DISCARD)) {
        leaving.current = true
        window.history.back()
      }
      return
    }
    // 移動が決まったときだけ古い確認を閉じる。別の popstate リスナーで閉じると
    // 未保存の入力を破棄するか尋ねた直後に、その確認まで消えることがある。
    dismissConfirm()
    setOverlay(null)
    await show(routeId())
    refresh().catch(showError)
  })
  const onBeforeUnload = useEffectEvent((event: BeforeUnloadEvent) => {
    if (dirty.current || runningRef.current > 0) event.preventDefault()
  })

  const droppable = !opened && !overlay
  const onDragOver = useEffectEvent((event: DragEvent) => {
    if (!event.dataTransfer?.types.includes("Files")) return
    // 対象外の場所に落としたPDFを、ブラウザが画面の代わりに開かないようにする。
    event.preventDefault()
    event.dataTransfer.dropEffect = droppable ? "copy" : "none"
    setDragging(droppable)
  })
  const onDrop = useEffectEvent((event: DragEvent) => {
    setDragging(false)
    if (!event.dataTransfer?.types.includes("Files")) return
    event.preventDefault()
    if (droppable) openImport(droppedFiles(event.dataTransfer))
  })

  useEffect(() => {
    const first = setTimeout(() => void start())
    const pop = () => void onPopState()
    const unload = (event: BeforeUnloadEvent) => onBeforeUnload(event)
    const over = (event: DragEvent) => onDragOver(event)
    const drop = (event: DragEvent) => onDrop(event)
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false)
    }
    window.addEventListener("popstate", pop)
    window.addEventListener("beforeunload", unload)
    document.addEventListener("dragover", over)
    document.addEventListener("dragleave", leave)
    document.addEventListener("drop", drop)
    return () => {
      clearTimeout(first)
      window.removeEventListener("popstate", pop)
      window.removeEventListener("beforeunload", unload)
      document.removeEventListener("dragover", over)
      document.removeEventListener("dragleave", leave)
      document.removeEventListener("drop", drop)
    }
  }, [])

  useEffect(() => {
    document.title = `${title} | 請求書デスク`
  }, [title])

  // 請求先と顧客マスターのどちらを変えても、一覧と開いている請求書の照合が変わる。
  const settings = {
    clients,
    demo,
    onLeave: async () => !dirty.current || (await confirm(DISCARD)),
    onReplaced: async () => {
      await refresh()
      if (current !== null) await open(current, false)
    },
    onClose: close,
  }

  return (
    <SidebarProvider
      open={opened ? menu.detail : menu.list}
      onOpenChange={(open) => setMenu({ ...menu, [opened ? "detail" : "list"]: open })}
      style={{ "--sidebar-width": "13rem" } as React.CSSProperties}
      className="h-dvh min-h-0 stacked:h-auto stacked:min-h-dvh"
    >
      <DeskSidebar
        atList={!opened}
        ready={listing !== null}
        onList={() => void (opened && back())}
        onCustomers={() => setOverlay({ kind: "customers", clientId })}
        onHistory={() => setOverlay({ kind: "history", invoiceId: null })}
        onSettings={() => openClients(clientId)}
      />
      <SidebarInset
        aria-busy={opening}
        className={cn(
          "min-h-0 min-w-0 overflow-auto bg-surface stacked:overflow-visible",
          opening && "cursor-progress"
        )}
      >
        {opened ? (
          <InvoiceDetail
            key={opened.turn}
            initial={opened.invoice}
            approving={opened.approving}
            clients={clients}
            position={positionOf(
              opened.invoice.id,
              order ?? visibleRows(rows ?? [], view).map((row) => row.id),
              rows ?? []
            )}
            onOpen={(id) => void go(id)}
            onBack={() => void back()}
            onSettings={() => openClients(clientId)}
            onHistory={() => setOverlay({ kind: "history", invoiceId: opened.invoice.id })}
            onExport={({ id, revision }) => void openBatch(new Map([[id, revision]]))}
            onDirty={markDirty}
            onSaved={async (invoice) => {
              follow(invoice)
              // 保存は済んでいる。一覧の更新に失敗しても、保存の失敗とは表示しない。
              await refresh().catch(showError)
            }}
          />
        ) : (
          <InvoiceList
            rows={rows}
            clients={clients}
            refreshing={refreshing}
            failed={failed}
            view={view}
            onView={setView}
            selection={selection}
            onSelection={select}
            returnTo={returnTo}
            onOpen={(id) => void go(id)}
            onStatus={(row, status) => void changeStatus(row, status)}
            onRefresh={() => {
              setRefreshing(true)
              void load()
            }}
            onImport={() => openImport()}
            onRead={() => void openRead()}
            onExport={() => void openBatch(selected.current)}
            onSettings={openClients}
          />
        )}
        {dragging && (
          <Empty className="pointer-events-none absolute inset-4 z-30 border-dashed border-primary bg-accent/95">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <UploadIcon />
              </EmptyMedia>
              <EmptyTitle>PDFやフォルダをドロップ</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </SidebarInset>

      {overlay?.kind === "import" && (
        <ImportDialog
          provider={provider}
          dropped={overlay.dropped}
          onImported={async () => {
            setView(DEFAULT_VIEW)
            await refresh()
          }}
          onClose={close}
        />
      )}
      {overlay?.kind === "customers" && (
        <CustomersDialog {...settings} initialId={overlay.clientId} onSettings={openClients} />
      )}
      {overlay?.kind === "clients" && <ClientsDialog {...settings} initialId={overlay.clientId} />}
      {overlay?.kind === "history" && (
        <HistoryDialog invoiceId={overlay.invoiceId} onClose={close} />
      )}
      {overlay?.kind === "batch" && (
        <BatchDialog
          rows={overlay.rows}
          payer={overlay.payer}
          onSettings={() => openClients(overlay.payer.id)}
          onCreated={async () => {
            const rest = new Map(selected.current)
            for (const row of overlay.rows) rest.delete(row.id)
            select(rest)
            // ファイルの作成は済んでいる。一覧の更新に失敗しても、作成の失敗とは表示しない。
            await refresh().catch(showError)
            if (current !== null) await open(current, false)
          }}
          onClose={close}
        />
      )}
      {overlay?.kind === "read" && (
        <ReadDialog
          targets={overlay.targets}
          onShow={(id) => {
            setOverlay(null)
            void go(id)
          }}
          onClose={close}
        />
      )}
    </SidebarProvider>
  )
}

function positionOf(id: number, order: number[], rows: Summary[]): Position | null {
  const index = order.indexOf(id)
  if (index < 0 || order.length < 2) return null
  // 絞り込んだ一覧を一周し、現在の請求書と確認済みのものは飛ばす。
  const drafts = new Set(rows.filter((row) => row.status === "draft").map((row) => row.id))
  const nextDraft = [...order.slice(index + 1), ...order.slice(0, index)].find((id) =>
    drafts.has(id)
  )
  return {
    index: index + 1,
    total: order.length,
    previous: order[index - 1] ?? null,
    next: order[index + 1] ?? null,
    nextDraft: nextDraft ?? null,
  }
}
