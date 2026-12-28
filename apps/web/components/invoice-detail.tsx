"use client"

import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"
import type { Client, Data, Draft, Invoice, Review, Status } from "@invoice/schemas"
import {
  ArrowLeftIcon,
  ArrowRightLeftIcon,
  BracesIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  FileTextIcon,
  HistoryIcon,
} from "lucide-react"
import { toast } from "sonner"

import { ApproveDialog } from "@/components/approve-dialog"
import { useConfirm } from "@/components/confirm"
import { DataDialog } from "@/components/data-dialog"
import { MenuTrigger } from "@/components/desk-sidebar"
import { IconButton } from "@/components/icon-button"
import { BankPanel, currentReview, ItemsPanel, SummaryPanel } from "@/components/invoice-fields"
import { Notice } from "@/components/notice"
import { ReadDialog } from "@/components/read-dialog"
import { ReadingsDialog } from "@/components/readings-dialog"
import { SourceViewer } from "@/components/source-viewer"
import { exportedNote, StatusMenu, statusQuestion } from "@/components/status-menu"
import { useTask } from "@/components/task"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useMedia } from "@/hooks/use-mobile"
import { api, messageOf } from "@/lib/api"
import { day, parseDay, STATUS_LABELS, yen } from "@/lib/format"
import { amountOf, inSummary, lineCount, textOf } from "@/lib/schema"

type Tab = "base" | "items" | "bank"

const REVIEW_DELAY = 360

// 縦に並べる時は、枠の中ではなくページ全体を送る。
const PANEL =
  "flex flex-col overflow-hidden! touch-pan-y! touch-pinch-zoom! *:min-w-0 *:flex-1 stacked:block stacked:max-h-none! stacked:overflow-visible!"

export interface Position {
  index: number
  total: number
  previous: number | null
  next: number | null
  nextDraft: number | null
}

interface InvoiceDetailProps {
  initial: Invoice
  /** 一覧で「確認済み」を選んで開いた。続けて確認のダイアログを出す。 */
  approving: boolean
  clients: Client[]
  position: Position | null
  onOpen: (id: number) => void
  onBack: () => void
  onSettings: () => void
  /** この請求書を含む出力履歴を開く。 */
  onHistory: () => void
  /** 保存済みのこの請求書だけで全銀ファイルを作る。 */
  onExport: (invoice: Invoice) => void
  onDirty: (dirty: boolean) => void
  /** 保存した状態と金額を一覧に反映する。 */
  onSaved: (invoice: Invoice) => Promise<void>
}

function draftOf({ data, amount, memo }: Draft): Draft {
  return { data, amount, memo }
}

export function InvoiceDetail({
  initial,
  approving,
  clients,
  position,
  onOpen,
  onBack,
  onSettings,
  onHistory,
  onExport,
  onDirty,
  onSaved,
}: InvoiceDetailProps) {
  const confirm = useConfirm()
  const [invoice, setInvoice] = useState(initial)
  const [draft, setDraft] = useState(() => draftOf(initial))
  const [reviewed, setReviewed] = useState<{ input: Draft; result: Review }>({
    input: draft,
    result: initial,
  })
  const acceptReview = useCallback(
    (result: Review) => setReviewed({ input: draft, result }),
    [draft]
  )
  const [reviewError, setReviewError] = useState("")
  const [dirty, setDirty] = useState(false)
  const [tab, setTab] = useState<Tab>("base")
  const [page, setPage] = useState(1)
  const [dialog, setDialog] = useState<"approve" | "readings" | "read" | "data" | null>(
    approving && isUsable(initial) ? "approve" : null
  )
  const saving = useTask()
  const form = useRef<HTMLFormElement>(null)
  const viewer = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const proceedButton = useRef<HTMLButtonElement>(null)
  const afterCloseRef = useRef<(() => void) | null>(null)

  // 原本と入力欄を縦に並べる幅では、境界を動かさない。globals.css の stacked と揃える。
  const stacked = useMedia("(max-width: 780px), (max-height: 560px)")

  const readOnly = invoice.status === "exported" || invoice.status === "paid"
  const nextDraft = position?.nextDraft
  const usable = isUsable(invoice)
  const due = parseDay(textOf(draft.data, "due_on") ?? "")
  const title = textOf(draft.data, "issuer") ?? "請求元未入力"

  useEffect(() => {
    // 確認や設定のダイアログを開いたまま読み直した時は、その操作位置を保つ。
    if (!document.querySelector('[role="dialog"]')) heading.current?.focus({ preventScroll: true })
    // 別の請求書へ移るか一覧へ戻る時には、入力の扱いは確認済みになっている。
    return () => onDirty(false)
  }, [onDirty])

  // 入力が落ち着いてから、保存時と同じ条件でサーバーに照合させる。
  useEffect(() => {
    if (!dirty || form.current?.querySelector(":invalid")) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const result = await api.review(invoice.id, invoice.revision, draft, controller.signal)
        if (controller.signal.aborted) return
        acceptReview(result)
        setReviewError("")
      } catch (error) {
        if (!controller.signal.aborted) setReviewError(messageOf(error))
      }
    }, REVIEW_DELAY)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [draft, dirty, invoice.id, invoice.revision, acceptReview])

  function edit(change: Partial<Draft>) {
    const next = { ...draft, ...change }
    // 数値・JSONの書きかけは値に変換できなくても破棄確認が必要。
    const changed =
      JSON.stringify(next) !== JSON.stringify(draftOf(invoice)) ||
      !!form.current?.querySelector(":invalid")
    setDraft(next)
    setDirty(changed)
    onDirty(changed)
    setReviewError("")
    if (!changed) setReviewed({ input: next, result: invoice })
  }

  function editData(name: string, value: unknown) {
    edit({ data: { ...draft.data, [name]: value } })
  }

  async function accept(result: Invoice, message: string) {
    setInvoice(result)
    setDraft(draftOf(result))
    setReviewed({ input: draftOf(result), result })
    setReviewError("")
    setDirty(false)
    onDirty(false)
    await onSaved(result)
    toast(message)
  }

  async function save(approve: boolean) {
    const reopened = !approve && invoice.status === "approved"
    await accept(
      await api.save(invoice.id, invoice.revision, draft, approve),
      approve
        ? "確認済みにしました。"
        : reopened
          ? "要確認に戻しました。"
          : "下書きを保存しました。"
    )
  }

  async function saveDraft() {
    if (invoice.status === "approved" && !(await confirm(statusQuestion(invoice, "draft")))) return
    await save(false)
  }

  /** 入力を保存せず、保存済みの内容のまま状態だけを変える。 */
  async function moveTo(status: Status) {
    await accept(
      await api.setStatus(invoice.id, invoice.revision, status),
      `${STATUS_LABELS[status]}に${status === "draft" ? "戻" : ""}しました。`
    )
  }

  async function changeStatus(status: Status) {
    if (status === "approved") return askApproval()
    // 状態を変えると入力欄は保存した内容に替わるため、値にできない文字を残したまま進めない。
    if (form.current?.reportValidity() === false) return
    if (invoice.status === "approved") {
      if (status === "exported") return onExport(invoice)
      // 編集中の内容も残し、要確認として保存する。
      if (status === "draft") return void saving.run(saveDraft)
    }
    if (await confirm(statusQuestion(invoice, status))) await saving.run(() => moveTo(status))
  }

  function askApproval() {
    if (form.current?.reportValidity() === false) return
    if (usable) setDialog("approve")
    else toast("原本を表示できないため、確認を完了できません。原本の保存先を確かめてください。")
  }

  /** 確認を終えた請求書から、次の要確認か一覧へ移る。確定できない入力があれば、その欄を示して止める。 */
  function proceed() {
    if (form.current?.reportValidity() === false) return
    if (nextDraft != null) onOpen(nextDraft)
    else onBack()
  }

  function showPage(next: number) {
    setPage(next)
    if (stacked) viewer.current?.scrollIntoView({ block: "start" })
  }

  /** 入力の形式に誤りがある間は、別のタブに隠さない。 */
  function selectTab(next: Tab) {
    if (next !== tab && form.current?.reportValidity() === false) return
    setTab(next)
  }

  function fix(fields: string[]) {
    const target = fields.find(inSummary) ?? fields[0] ?? ""
    const next: Tab = inSummary(target) ? "base" : "bank"
    setTab(next)
    setDialog(null)
    afterCloseRef.current = () => {
      const field = form.current?.elements.namedItem(target)
      const tabButton = document.querySelector<HTMLElement>(`[data-tab="${next}"]`)
      const destination = field instanceof HTMLElement ? field : tabButton
      destination?.focus({ preventScroll: true })
      destination?.scrollIntoView?.({ block: "center" })
    }
  }

  function applyReading(name: string) {
    const data = structuredClone(invoice.readings[name]) as Data
    setTab("base")
    setDialog(null)
    edit({ data, amount: null })
    toast("読取結果を反映しました。各項目と振込額を確認してください。")
  }

  const review = reviewError ? null : currentReview(draft, reviewed.input, reviewed.result)
  const panel = {
    schema: invoice.schema,
    clients,
    extracted: invoice.extracted,
    pages: invoice.pages,
    draft,
    review,
    readOnly,
    onEdit: edit,
    onEditData: editData,
    onShowPage: showPage,
    onSettings,
  }

  return (
    <section
      aria-label="請求書詳細"
      className="flex h-full min-h-0 flex-col bg-background [--gutter:24px] max-md:[--gutter:14px] stacked:h-auto"
    >
      <header className="flex min-h-14 shrink-0 items-center gap-2 border-b px-(--gutter) py-2 max-sm:flex-wrap max-sm:gap-y-1">
        <MenuTrigger />
        <Button asChild variant="ghost" className="max-sm:px-1.5">
          <Link
            href="/"
            prefetch={false}
            onClick={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              onBack()
            }}
          >
            <ArrowLeftIcon data-icon="inline-start" />
            一覧に戻る
          </Link>
        </Button>
        <Separator orientation="vertical" className="mx-1 h-5! self-center! max-sm:hidden" />
        <div className="min-w-0 flex-1 max-sm:order-last max-sm:basis-full">
          <SourceInfo invoice={invoice} onOpen={setDialog} />
        </div>
        {position && (
          <nav aria-label="請求書の移動" className="max-sm:ml-auto">
            <ButtonGroup aria-label="前後の請求書">
              <IconButton
                variant="outline"
                size="icon-sm"
                label="前の請求書"
                disabled={position.previous === null}
                onClick={() => position.previous !== null && onOpen(position.previous)}
              >
                <ChevronLeftIcon />
              </IconButton>
              <ButtonGroupText className="whitespace-nowrap max-2xs:hidden">
                {position.index} / {position.total}
              </ButtonGroupText>
              <IconButton
                variant="outline"
                size="icon-sm"
                label="次の請求書"
                disabled={position.next === null}
                onClick={() => position.next !== null && onOpen(position.next)}
              >
                <ChevronRightIcon />
              </IconButton>
            </ButtonGroup>
          </nav>
        )}
      </header>

      <ResizablePanelGroup
        orientation="horizontal"
        disabled={stacked}
        className="min-h-0 flex-1 touch-pan-y! touch-pinch-zoom! stacked:h-auto! stacked:flex-none! stacked:flex-col! stacked:overflow-visible! stacked:*:data-panel:flex-none!"
      >
        <ResizablePanel id="source" defaultSize="50%" minSize="30%" className={PANEL}>
          <SourceViewer ref={viewer} invoice={invoice} page={page} onPage={setPage} />
        </ResizablePanel>
        <ResizableHandle
          withHandle
          aria-label="原本と入力欄の境界"
          title="ドラッグで幅を変更。ダブルクリックで同じ幅に戻します。"
          className="stacked:hidden [&>div]:h-10 [&>div]:w-1.5 [&>div]:bg-input"
        />
        <ResizablePanel id="fields" defaultSize="50%" minSize="30%" className={PANEL}>
          <section aria-label="確認・編集" className="flex h-full min-h-0 min-w-0 flex-col">
            <div className="flex shrink-0 flex-col gap-2 px-(--panel) pt-4 pb-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h1
                    ref={heading}
                    tabIndex={-1}
                    title={title}
                    className="truncate text-xl font-semibold outline-none max-md:text-lg"
                  >
                    {title}
                  </h1>
                  <p className="mt-0.5 text-[13px] text-muted-foreground max-xs:text-xs">
                    請求先{" "}
                    {review?.client_id === null ? (
                      <strong className="font-semibold text-warning-foreground">未分類</strong>
                    ) : (
                      <strong className="font-semibold text-foreground">
                        {review ? (review.client_name ?? "照合中") : "未照合"}
                      </strong>
                    )}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-xs text-muted-foreground">
                    請求額（税込） {yen(amountOf(draft.data, "total"), "未入力")}
                  </p>
                  <p
                    aria-label="振込額の確認"
                    className="mt-0.5 flex items-baseline justify-end gap-2"
                  >
                    <span className="text-sm text-muted-foreground">振込額</span>
                    <strong className="text-2xl leading-tight font-semibold tracking-tight max-md:text-xl">
                      {yen(draft.amount, "未入力")}
                    </strong>
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground max-xs:text-xs">
                <StatusMenu
                  current={invoice}
                  unsaved={dirty}
                  disabled={saving.busy}
                  onSelect={(status) => void changeStatus(status)}
                />
                <span>
                  支払期限{" "}
                  <span className="whitespace-nowrap">
                    {day(due, due === null ? "入力中" : "未入力")}
                  </span>
                </span>
              </div>
            </div>

            <Tabs
              value={tab}
              onValueChange={(value) => selectTab(value as Tab)}
              className="min-h-0 flex-1 gap-0"
            >
              <TabsList aria-label="編集項目" className="mx-(--panel) mb-1 w-auto shrink-0">
                <TabsTrigger data-tab="base" value="base">
                  基本情報
                </TabsTrigger>
                <TabsTrigger data-tab="items" value="items">
                  明細・税 <Badge variant="outline">{lineCount(draft.data)}</Badge>
                </TabsTrigger>
                <TabsTrigger data-tab="bank" value="bank">
                  振込先
                </TabsTrigger>
              </TabsList>
              <form
                ref={form}
                autoComplete="off"
                noValidate
                className="flex min-h-0 flex-1 flex-col"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!readOnly && event.currentTarget.reportValidity()) void saving.run(saveDraft)
                }}
              >
                <div
                  key={tab}
                  inert={saving.busy}
                  className="min-h-0 flex-1 scroll-py-4 overflow-y-auto px-(--panel) pt-4.5 pb-7 stacked:overflow-visible"
                >
                  <OutputNotice invoice={invoice} readOnly={readOnly} onHistory={onHistory} />
                  {reviewError && (
                    <Notice tone="warning" title="入力内容を照合できません" live className="mb-4">
                      {reviewError}
                    </Notice>
                  )}
                  <TabsContent value="base">
                    <SummaryPanel {...panel} />
                  </TabsContent>
                  <TabsContent value="items">
                    <ItemsPanel {...panel} />
                  </TabsContent>
                  <TabsContent value="bank">
                    <BankPanel {...panel} />
                  </TabsContent>
                </div>
                {saving.error && (
                  <div className="max-h-32 shrink-0 overflow-auto px-(--panel) pb-3">
                    <Notice tone="destructive">{saving.error}</Notice>
                  </div>
                )}
                {!readOnly && (
                  <footer className="flex min-h-16 shrink-0 items-center gap-2 border-t bg-background px-(--panel) py-3 stacked:sticky stacked:bottom-0 stacked:z-20">
                    <div role="status" className="mr-auto">
                      {dirty && <Badge variant="warning">未保存</Badge>}
                    </div>
                    <Button type="submit" variant="outline" disabled={saving.busy}>
                      {saving.busy && <Spinner data-icon="inline-start" />}
                      {invoice.status === "approved" ? "要確認に戻す" : "下書き保存"}
                    </Button>
                    {/* 押した直後に入力が確定すると操作が替わる。別のボタンにして、替わった先を実行しない。 */}
                    {invoice.status === "approved" && !dirty ? (
                      <Button
                        key={nextDraft != null ? "next" : "list"}
                        ref={proceedButton}
                        type="button"
                        disabled={saving.busy}
                        onClick={proceed}
                      >
                        {nextDraft != null ? "次の要確認へ" : "一覧に戻る"}
                        <ChevronRightIcon data-icon="inline-end" />
                      </Button>
                    ) : (
                      <Button
                        key="approve"
                        type="button"
                        disabled={saving.busy || !usable}
                        onClick={askApproval}
                      >
                        <CheckIcon data-icon="inline-start" />
                        確認を完了
                      </Button>
                    )}
                  </footer>
                )}
              </form>
            </Tabs>
          </section>
        </ResizablePanel>
      </ResizablePanelGroup>

      {dialog === "approve" && (
        <ApproveDialog
          invoice={invoice}
          draft={draft}
          readOnly={readOnly}
          afterCloseRef={afterCloseRef}
          fallbackRef={proceedButton}
          onReview={acceptReview}
          onFix={fix}
          onApprove={async () => {
            await (readOnly ? moveTo("approved") : save(true))
            setDialog(null)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "readings" && (
        <ReadingsDialog
          invoice={invoice}
          readOnly={readOnly}
          onRead={() => setDialog("read")}
          onApply={applyReading}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "read" && (
        <ReadDialog
          targets={[{ id: invoice.id, name: invoice.filename, pages: invoice.pages }]}
          onRead={async () => {
            // 比較結果だけを取り込み、編集中の内容と版は変えない。
            const { readings, reading_matches } = await api.invoice(invoice.id)
            setInvoice((current) => ({ ...current, readings, reading_matches }))
          }}
          onShow={() => setDialog("readings")}
          onClose={() => setDialog("readings")}
        />
      )}
      {dialog === "data" && (
        <DataDialog invoice={invoice} dirty={dirty} onClose={() => setDialog(null)} />
      )}
    </section>
  )
}

/** 原本を確かめられない請求書は、確認済みにできない。 */
function isUsable({ source_path: path, source_error: error }: Invoice): boolean {
  return path !== null && error === null
}

/** 編集できない理由と、作成済みの全銀ファイル。状態を戻した後も、二重の振込に気付けるように残す。 */
function OutputNotice({
  invoice: { status, batch_id: batchId, transfer_date: date },
  readOnly,
  onHistory,
}: {
  invoice: Invoice
  readOnly: boolean
  onHistory: () => void
}) {
  if (!readOnly && batchId === null) return null
  return (
    <Notice
      tone={readOnly ? "default" : "warning"}
      title={batchId === null ? STATUS_LABELS[status] : `出力 #${batchId}　振込指定日 ${day(date)}`}
      className="mb-4"
    >
      {readOnly
        ? `${STATUS_LABELS[status]}のため編集できません。修正する時は、状態を「要確認」に戻してください。`
        : batchId !== null && exportedNote(batchId)}
      {batchId !== null && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2 flex text-foreground"
          onClick={onHistory}
        >
          <HistoryIcon data-icon="inline-start" />
          この請求書の出力履歴
        </Button>
      )}
    </Notice>
  )
}

function SourceInfo({
  invoice,
  onOpen,
}: {
  invoice: Invoice
  onOpen: (name: "data" | "readings") => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef<"data" | "readings" | null>(null)
  const compared = Object.keys(invoice.readings).length > 0
  const path = invoice.source_path

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="sm"
          aria-label={`原本情報・AI ${invoice.filename}`}
          className="max-w-full max-sm:-ml-2"
        >
          <FileTextIcon data-icon="inline-start" />
          <span className="truncate">{invoice.filename}</span>
          <span className="text-xs text-muted-foreground">原本情報・AI</span>
          <ChevronDownIcon data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="原本情報"
        collisionPadding={12}
        className="w-[min(26rem,calc(100vw-24px))]"
        onCloseAutoFocus={(event) => {
          const name = pending.current
          if (name) {
            event.preventDefault()
            pending.current = null
            trigger.current?.focus()
            onOpen(name)
          }
        }}
      >
        <PopoverHeader>
          <PopoverTitle>原本情報</PopoverTitle>
          <PopoverDescription className="wrap-anywhere select-all">
            {path ?? "旧台帳の画像です。同じPDFを取り込んで原本を紐付けてください。"}
          </PopoverDescription>
        </PopoverHeader>
        <div className="text-sm">登録方法　{invoice.provider}</div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              pending.current = "readings"
              setOpen(false)
            }}
          >
            <ArrowRightLeftIcon data-icon="inline-start" />
            {compared ? "AI結果を比較" : "読取・比較"}
          </Button>
          {path && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(path)
                  toast("原本パスをコピーしました。")
                } catch {
                  toast.error("パスを選択してコピーしてください。")
                }
              }}
            >
              <CopyIcon data-icon="inline-start" />
              原本パスをコピー
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              pending.current = "data"
              setOpen(false)
            }}
          >
            <BracesIcon data-icon="inline-start" />
            保存済みJSON
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
