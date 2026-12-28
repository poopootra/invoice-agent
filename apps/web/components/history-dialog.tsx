"use client"

import { useEffect, useState } from "react"
import type { BatchHistory, BatchInvoice } from "@invoice/schemas"
import { ChevronDownIcon, DownloadIcon } from "lucide-react"

import { Loading } from "@/components/loading"
import { Modal } from "@/components/modal"
import { Records } from "@/components/records"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { api, batchFileUrl, messageOf } from "@/lib/api"
import { day, yen } from "@/lib/format"

const COLUMNS = [
  { title: "出力番号・作成日時" },
  { title: "振込指定日" },
  { title: "請求先" },
  { title: "請求元・請求番号・振込額" },
  { title: "件数" },
  { title: "振込合計", amount: true },
  { title: "ファイル" },
]

const timestamp = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

/** 出力した時点の明細。開いている請求書から見た時は、その請求書を先頭に示す。 */
function Targets({ invoices, invoiceId }: { invoices: BatchInvoice[]; invoiceId: number | null }) {
  const [first, ...rest] = invoices.toSorted(
    (a, b) => Number(b.id === invoiceId) - Number(a.id === invoiceId)
  )
  if (!first) return "—"
  const line = (invoice: BatchInvoice) => (
    <span key={invoice.id} className="block">
      {`${invoice.issuer ?? "請求元未入力"}　${invoice.invoice_number || invoice.filename}　`}
      <span className="whitespace-nowrap">{yen(invoice.amount)}</span>
    </span>
  )
  if (!rest.length) return line(first)
  return (
    <Collapsible>
      {line(first)}
      <CollapsibleTrigger asChild>
        <Button variant="link" size="sm" className="group h-auto px-0">
          ほか{rest.length}件
          <ChevronDownIcon data-icon="inline-end" className="group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{rest.map(line)}</CollapsibleContent>
    </Collapsible>
  )
}

interface HistoryDialogProps {
  /** 1件の請求書を含む出力だけを示す。null は台帳全体。 */
  invoiceId: number | null
  onClose: () => void
}

export function HistoryDialog({ invoiceId, onClose }: HistoryDialogProps) {
  const [loaded, setLoaded] = useState<BatchHistory[] | null>(null)
  const [error, setError] = useState("")

  useEffect(() => {
    let current = true
    api.batches().then(
      (result) => current && setLoaded(result.history),
      (problem) => current && setError(messageOf(problem))
    )
    return () => {
      current = false
    }
  }, [])

  const history =
    loaded?.filter(
      ({ invoices }) => invoiceId === null || invoices.some(({ id }) => id === invoiceId)
    ) ?? null

  return (
    <Modal
      title={invoiceId === null ? "全銀出力履歴" : "この請求書の出力履歴"}
      size="full"
      task={{ busy: false, error }}
      onClose={onClose}
    >
      {history === null ? (
        !error && <Loading>出力履歴を読み込んでいます…</Loading>
      ) : history.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>出力履歴はありません</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <Records
          label="全銀出力履歴"
          columns={COLUMNS}
          rows={history.map((batch) => {
            // SQLite の CURRENT_TIMESTAMP は UTC。
            const created = batch.created_at.replace(" ", "T") + "Z"
            return {
              key: batch.id,
              cells: [
                <div key="created">
                  <strong>#{batch.id}</strong>
                  <time
                    title="日本時間"
                    dateTime={created}
                    className="block text-xs text-muted-foreground"
                  >
                    {timestamp.format(new Date(created))}
                  </time>
                </div>,
                <time key="date" className="whitespace-nowrap" dateTime={batch.transfer_date}>
                  {day(batch.transfer_date)}
                </time>,
                batch.client_name,
                <Targets key="targets" invoices={batch.invoices} invoiceId={invoiceId} />,
                `${batch.count}件`,
                yen(batch.total),
                <div key="file">
                  <Button asChild variant="link" size="sm" className="h-auto p-0">
                    <a href={batchFileUrl(batch.id)} download>
                      <DownloadIcon data-icon="inline-start" />
                      ダウンロード
                      <span className="sr-only">（出力番号 #{batch.id}）</span>
                    </a>
                  </Button>
                  <span className="block max-w-52 text-xs text-muted-foreground max-sm:ml-auto">
                    {batch.filename}
                  </span>
                </div>,
              ],
            }
          })}
        />
      )}
    </Modal>
  )
}
