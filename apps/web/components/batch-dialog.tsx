"use client"

import { useEffect, useState } from "react"
import type { Batch, BatchHistory, BatchPreview, BatchRequest, Summary } from "@invoice/schemas"
import { DownloadIcon } from "lucide-react"

import { Choice } from "@/components/choice"
import { DateInput } from "@/components/date-input"
import { Loading } from "@/components/loading"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/notice"
import { Details, Records } from "@/components/records"
import { useTask } from "@/components/task"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { api, batchFileUrl, messageOf } from "@/lib/api"
import { accountText, day, number, yen } from "@/lib/format"
import { sumOf, type Payer } from "@/lib/list"

interface BatchDialogProps {
  /** 同じ請求先の、確認済みか出力済みの請求書。 */
  rows: Summary[]
  /** 支払う請求先。依頼人はここでは変えず、設定で変える。 */
  payer: Payer
  onSettings: () => void
  onCreated: () => Promise<void>
  onClose: () => void
}

/** 対象と振込指定日 → 出力内容の確認 → 作成したファイル、の順に進む。 */
export function BatchDialog({ rows, payer, onSettings, onCreated, onClose }: BatchDialogProps) {
  const task = useTask()
  const { setError } = task
  const repeated = rows.filter((row) => row.batch_id !== null)
  const reexport = repeated.length > 0
  // 再出力では、過去の出力を示せるまで先へ進めない。
  const [history, setHistory] = useState<BatchHistory[] | null>(reexport ? null : [])
  const [date, setDate] = useState("")
  const [undated, setUndated] = useState(false)
  const [preview, setPreview] = useState<BatchPreview | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [unpaid, setUnpaid] = useState(false)
  const [created, setCreated] = useState<Batch | null>(null)
  const [dateProblem, setDateProblem] = useState("")

  useEffect(() => {
    if (!reexport) return
    let current = true
    api.batches().then(
      (result) => current && setHistory(result.history),
      (error) => current && setError(messageOf(error))
    )
    return () => {
      current = false
    }
  }, [reexport, setError])

  const request: BatchRequest = {
    items: rows.map(({ id, revision }) => ({ id, revision })),
    client_id: payer.id,
    client_revision: payer.revision,
    sender: payer.sender,
    transfer_date: date,
  }
  const sender: [string, string][] = [
    ["請求先", payer.name],
    ["依頼人", `${payer.sender.name_kana}　${payer.sender.client_code}`],
    ["出金口座", accountText(payer.sender)],
  ]
  /** この請求書を含む過去の出力番号と振込指定日。 */
  const outputsOf = (row: Summary) =>
    (history ?? [])
      .filter(({ invoices }) => invoices.some(({ id }) => id === row.id))
      .map((batch) => `#${batch.id}（${day(batch.transfer_date)}）`)
      .join("、")

  if (created) {
    return (
      <Modal
        title="全銀ファイルを作成しました"
        task={task}
        onClose={onClose}
        footer={
          <>
            <Button variant="outline" onClick={onClose}>
              閉じる
            </Button>
            <Button asChild>
              <a href={batchFileUrl(created.id)} download>
                <DownloadIcon data-icon="inline-start" />
                ダウンロード
              </a>
            </Button>
          </>
        }
      >
        <Notice tone="success">
          {day(created.transfer_date)}　{created.count}件　{yen(created.total)}
        </Notice>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          出力履歴から再取得できます。銀行への送信は行っていません。
        </p>
      </Modal>
    )
  }

  if (preview) {
    const repeatedCount = preview.reexport_count
    return (
      <Modal
        title="振込データの最終確認"
        size="large"
        task={task}
        onClose={onClose}
        footer={
          <>
            <Button
              variant="outline"
              disabled={task.busy}
              onClick={() => {
                setError("")
                setPreview(null)
              }}
            >
              戻る
            </Button>
            <Button
              disabled={!agreed || (repeatedCount > 0 && !unpaid) || task.busy}
              onClick={() =>
                void task.run(async () => {
                  setCreated(await api.createBatch(request, repeatedCount > 0 && unpaid))
                  await onCreated()
                })
              }
            >
              {task.busy && <Spinner data-icon="inline-start" />}
              全銀ファイルを作成
            </Button>
          </>
        }
      >
        <Notice>作成すると、対象の請求書は出力済みになります。銀行への送信は行いません。</Notice>
        {repeatedCount > 0 && (
          <Notice tone="warning" title={`再出力　${repeatedCount}件`}>
            {repeated
              .map(
                (row) =>
                  `${row.issuer ?? row.filename}　${row.invoice_number ?? "番号なし"}　${yen(row.amount)}　過去の出力 ${outputsOf(row)}`
              )
              .join("\n")}
          </Notice>
        )}
        <Details
          label="振込指定日と出金口座"
          items={[["振込指定日", day(preview.transfer_date)], ...sender]}
        />
        <Total count={preview.count} total={preview.total} />
        <Records
          label="振込先"
          columns={[
            { title: "請求元" },
            { title: "登録名義" },
            { title: "振込先口座" },
            { title: "振込額", amount: true },
          ]}
          rows={preview.transfers.map((transfer, index) => ({
            key: index,
            cells: [
              transfer.issuer,
              transfer.account_holder_kana,
              accountText(transfer),
              yen(transfer.amount),
            ],
          }))}
        />
        <p className="text-xs text-muted-foreground">
          ファイルサイズ　{number(preview.bytes)} バイト
        </p>
        <div>
          <Choice checked={agreed} onChange={setAgreed} disabled={task.busy}>
            振込指定日・出金口座・振込先・金額を確認しました
          </Choice>
          {repeatedCount > 0 && (
            <Choice checked={unpaid} onChange={setUnpaid} disabled={task.busy}>
              再出力する{repeatedCount}
              件は、過去のファイルでは振り込まれておらず、二重振込にならないことを確認しました
            </Choice>
          )}
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      title="全銀出力"
      size="large"
      task={task}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" disabled={task.busy} onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" form="batch-form" disabled={!history || task.busy}>
            {task.busy && <Spinner data-icon="inline-start" />}
            出力内容を確認
          </Button>
        </>
      }
    >
      <Total count={rows.length} total={sumOf(rows, "amount")} />
      {reexport && (
        <Notice tone="warning" title={`再出力　${repeated.length}件`}>
          過去の全銀ファイルにも含まれています。銀行で振込済みの請求書は、一覧で選択から外してください。
        </Notice>
      )}
      <Records
        label="振込対象の請求書"
        columns={[
          { title: "請求元" },
          { title: "請求番号" },
          { title: "支払期限" },
          ...(reexport ? [{ title: "過去の出力" }] : []),
          { title: "振込額", amount: true },
        ]}
        rows={rows.map((row) => ({
          key: row.id,
          cells: [
            row.issuer,
            row.invoice_number,
            day(row.due_on),
            ...(reexport ? [outputsOf(row) || "なし"] : []),
            yen(row.amount),
          ],
        }))}
      />
      {history ? (
        <form
          id="batch-form"
          noValidate
          autoComplete="off"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            if (!form.reportValidity()) {
              form.querySelector<HTMLElement>(":invalid")?.focus()
              return
            }
            void task.run(async () => {
              if (!date) {
                setUndated(true)
                form.querySelector<HTMLInputElement>("#transfer-date")?.focus()
                throw new Error("振込指定日を入力してください。")
              }
              setPreview(await api.previewBatch(request))
              setAgreed(false)
              setUnpaid(false)
            })
          }}
        >
          <Field className="max-w-65 gap-1.5" data-invalid={undated || !!dateProblem}>
            <FieldLabel htmlFor="transfer-date">振込指定日</FieldLabel>
            <DateInput
              id="transfer-date"
              label="振込指定日"
              name="transfer_date"
              aria-required
              aria-invalid={undated || !!dateProblem}
              aria-describedby={dateProblem ? "transfer-date-error" : undefined}
              value={date}
              onProblem={setDateProblem}
              onChange={(value) => {
                setDate(value)
                setUndated(false)
                setError("")
              }}
            />
            {dateProblem && <FieldError id="transfer-date-error">{dateProblem}</FieldError>}
          </Field>
          <div>
            <Details label="振込依頼人" items={sender} />
            <Button
              type="button"
              variant="link"
              size="sm"
              className="mt-1 h-auto px-1"
              disabled={task.busy}
              onClick={onSettings}
            >
              請求先の設定で変更
            </Button>
          </div>
        </form>
      ) : (
        !task.error && <Loading>過去の出力を確認しています…</Loading>
      )}
    </Modal>
  )
}

function Total({ count, total }: { count: number; total: number }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
      <h3 className="text-sm font-semibold">振込対象　{count}件</h3>
      <span className="flex-1" />
      <small className="text-xs text-muted-foreground">振込合計</small>
      <strong className="text-xl font-semibold text-primary max-sm:text-[17px]">
        {yen(total)}
      </strong>
    </div>
  )
}
