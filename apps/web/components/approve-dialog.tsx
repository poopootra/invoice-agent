"use client"

import { useEffect, useState, type RefObject } from "react"
import type { Draft, Invoice, Review } from "@invoice/schemas"

import { Choice } from "@/components/choice"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/notice"
import { Details } from "@/components/records"
import { exportedNote } from "@/components/status-menu"
import { useTask } from "@/components/task"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { api, messageOf } from "@/lib/api"
import { accountText, yen } from "@/lib/format"
import { amountOf, inSummary } from "@/lib/schema"

interface ApproveDialogProps {
  invoice: Pick<Invoice, "id" | "revision" | "batch_id">
  draft: Draft
  /** 出力済みか支払い済みで、このままでは修正できない。 */
  readOnly: boolean
  afterCloseRef: RefObject<(() => void) | null>
  /** 確認を終えた後に続ける操作。 */
  fallbackRef: RefObject<HTMLElement | null>
  onReview: (review: Review) => void
  onFix: (fields: string[]) => void
  onApprove: () => Promise<void>
  onClose: () => void
}

/** 確認を完了する前に最新の条件で照合し、直す項目か確認する内容のどちらかを示す。 */
export function ApproveDialog({
  invoice,
  draft,
  readOnly,
  afterCloseRef,
  fallbackRef,
  onReview,
  onFix,
  onApprove,
  onClose,
}: ApproveDialogProps) {
  const task = useTask()
  const { setError } = task
  const [review, setReview] = useState<Review | null>(null)
  const [failed, setFailed] = useState(false)
  const [agreed, setAgreed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    api.review(invoice.id, invoice.revision, draft, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return
        setReview(result)
        onReview(result)
      },
      (error) => {
        if (controller.signal.aborted) return
        setFailed(true)
        setError(messageOf(error))
      }
    )
    return () => controller.abort()
  }, [invoice.id, invoice.revision, draft, onReview, setError])

  const cancel = (
    <Button variant="outline" disabled={task.busy} onClick={onClose}>
      キャンセル
    </Button>
  )
  const customer = review?.match.customer

  let content: React.ReactNode
  let action: React.ReactNode = null
  if (!review) {
    content = failed ? null : (
      <p role="status" className="flex items-center gap-2 text-muted-foreground">
        <Spinner role="presentation" aria-hidden="true" />
        照合しています…
      </p>
    )
  } else if (review.issues.length || !customer) {
    content = (
      <Notice tone="warning" title="以下を修正してから確認を完了してください。">
        <ul className="ml-4 list-disc whitespace-normal">
          {review.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
        {readOnly && "修正するには、状態を「要確認」に戻してください。"}
      </Notice>
    )
    action = !readOnly && (
      <Button onClick={() => onFix(review.fields)}>
        {review.fields.some(inSummary) ? "基本情報を確認" : "振込先を確認"}
      </Button>
    )
  } else {
    content = (
      <>
        {invoice.batch_id !== null && (
          <Notice tone="warning">{exportedNote(invoice.batch_id)}</Notice>
        )}
        {review.warning && <Notice tone="warning">{review.warning}</Notice>}
        <Notice tone="success">{review.match.message}</Notice>
        <Details
          label="確認する内容"
          items={[
            ["請求先", review.client_name],
            ["登録顧客", customer.customer_name],
            ["請求額", yen(amountOf(draft.data, "total"))],
            [
              "振込額",
              <strong key="amount" className="text-lg font-semibold text-primary">
                {yen(draft.amount)}
              </strong>,
            ],
            ...(review.difference
              ? ([
                  ["請求額との差額", yen(review.difference)],
                  ["差額の理由", draft.memo],
                ] as [string, React.ReactNode][])
              : []),
            ["口座", accountText(customer)],
            ["登録名義", customer.account_holder_kana],
          ]}
        />
        <Choice checked={agreed} onChange={setAgreed} disabled={task.busy}>
          原本、登録口座、振込額を確認しました
        </Choice>
      </>
    )
    action = (
      <Button disabled={!agreed || task.busy} onClick={() => void task.run(onApprove)}>
        {task.busy && <Spinner data-icon="inline-start" />}
        確認済みにする
      </Button>
    )
  }

  return (
    <Modal
      title="請求書の確認"
      task={task}
      afterCloseRef={afterCloseRef}
      fallbackRef={fallbackRef}
      onClose={onClose}
      footer={
        <>
          {cancel}
          {action}
        </>
      }
    >
      {content}
    </Modal>
  )
}
