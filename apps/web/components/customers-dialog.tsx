"use client"

import { useEffect, useRef, useState } from "react"
import type { Client, Customer, CustomerPreview } from "@invoice/schemas"
import { DownloadIcon, SettingsIcon, UploadIcon } from "lucide-react"
import { toast } from "sonner"

import type { ClientDialogProps } from "@/components/clients-dialog"
import { Loading } from "@/components/loading"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/notice"
import { Details, Records } from "@/components/records"
import { useTask } from "@/components/task"
import { showError } from "@/components/toasts"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { api, CUSTOMER_TEMPLATE_URL, messageOf } from "@/lib/api"
import { accountText } from "@/lib/format"

const MAX_CSV_BYTES = 4 * 1024 * 1024
const COLUMNS = [
  { title: "顧客ID" },
  { title: "顧客名" },
  { title: "銀行・支店・種別・番号" },
  { title: "口座名義カナ" },
]

interface CustomersDialogProps extends ClientDialogProps {
  /** このダイアログを閉じて、請求先の設定を開く。会社を選んでいれば、その会社から始める。 */
  onSettings: (clientId: number | null) => void
}

/** 請求先ごとの請求元の登録口座と、CSVによる全件の置き換え。置き換える前に請求書への影響を示す。 */
export function CustomersDialog({
  clients,
  initialId,
  onLeave,
  onReplaced,
  onClose,
  onSettings,
}: CustomersDialogProps) {
  const task = useTask()
  const { setError } = task
  const [picked, setPicked] = useState(initialId)
  // 複数の会社から1社に決まっていなければ、選ぶまで何も表示しない。
  const client =
    clients.find(({ id }) => id === picked) ?? (clients.length === 1 ? clients[0] : undefined)
  const clientId = client?.id
  // 読み込めなかった会社の口座は null にして、読み込み中と区別する。
  const [loaded, setLoaded] = useState<{ clientId: number; customers: Customer[] | null }>()
  const customers = loaded?.clientId === clientId ? loaded?.customers : undefined
  // 影響を確かめた会社とCSVを組で持ち、置き換えにも同じ会社を使う。
  const [change, setChange] = useState<{
    client: Client
    name: string
    csv: ArrayBuffer
    preview: CustomerPreview
  } | null>(null)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (clientId === undefined) return
    let current = true
    api.customers(clientId).then(
      (result) => current && setLoaded({ clientId, customers: result.customers }),
      (error) => {
        if (!current) return
        setLoaded({ clientId, customers: null })
        setError(messageOf(error))
      }
    )
    return () => {
      current = false
    }
  }, [clientId, setError])

  async function preview(client: Client, file: File) {
    if (file.size > MAX_CSV_BYTES) throw new Error("CSVは4MB以内で選択してください。")
    const csv = await file.arrayBuffer()
    const preview = await api.previewCustomers(csv, client.id)
    setChange({ client, name: file.name, csv, preview })
  }

  async function replace({ client, csv, preview }: NonNullable<typeof change>) {
    if (!(await onLeave())) return
    const result = await api.replaceCustomers(csv, preview.version, client.id)
    // 置き換えは済んでいる。一覧の更新に失敗しても、置き換えの失敗とは表示しない。
    await onReplaced().catch(showError)
    onClose()
    toast(
      `「${client.name}」の顧客マスターを更新しました。照合 ${result.matched}件、警告 ${result.alerts}件、確認解除 ${result.reset}件`
    )
  }

  if (change) {
    const { previous, count, matched, alerts, reset } = change.preview
    return (
      <Modal
        title="顧客マスターを更新"
        description={change.client.name}
        task={task}
        onClose={onClose}
        footer={
          <>
            <Button
              variant="outline"
              disabled={task.busy}
              onClick={() => {
                setError("")
                setChange(null)
              }}
            >
              戻る
            </Button>
            <Button disabled={task.busy} onClick={() => void task.run(() => replace(change))}>
              {task.busy && <Spinner data-icon="inline-start" />}
              全件を置き換える
            </Button>
          </>
        }
      >
        <Notice tone="warning" title={change.name}>
          {`「${change.client.name}」の全口座をこのCSVの内容で置き換えます。CSVにない口座は削除されます。ほかの請求先の口座は変わりません。`}
        </Notice>
        <Details
          label="更新内容"
          items={[
            ["登録口座", `${previous}件 → ${count}件`],
            ["照合できる請求書", `${matched}件`],
            ["振込先に警告が出る請求書", `${alerts}件`],
            ["確認を解除する請求書", `${reset}件`],
          ]}
        />
        <p className="text-xs leading-relaxed text-muted-foreground">
          この請求先の未出力の請求書を再照合します。確認済みの振込先情報が変わると、再度の確認が必要です。
        </p>
      </Modal>
    )
  }

  return (
    <Modal
      title="顧客マスター"
      size="large"
      task={task}
      onClose={onClose}
      footer={
        clients.length > 0 && (
          <>
            <Button asChild variant="outline">
              <a href={CUSTOMER_TEMPLATE_URL} download>
                <DownloadIcon data-icon="inline-start" />
                ひな形を保存
              </a>
            </Button>
            <Button disabled={!client || task.busy} onClick={() => picker.current?.click()}>
              {task.busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <UploadIcon data-icon="inline-start" />
              )}
              CSVを読み込む
            </Button>
            <Input
              ref={picker}
              type="file"
              name="customers_csv"
              accept=".csv,text/csv"
              aria-label="顧客マスターのCSV"
              className="hidden"
              disabled={!client || task.busy}
              onChange={(event) => {
                const file = event.target.files?.[0]
                // 同じファイルを直して選び直しても反応させる。
                event.target.value = ""
                if (file && client) void task.run(() => preview(client, file))
              }}
            />
          </>
        )
      }
    >
      {clients.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>請求先が登録されていません</EmptyTitle>
            <EmptyDescription>
              顧客マスターは、支払う会社（請求先）ごとに登録します。先に「設定」で請求先を登録してください。
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => onSettings(null)}>
              <SettingsIcon data-icon="inline-start" />
              請求先を登録
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className="flex shrink-0 items-end gap-2">
            <Field className="min-w-0 flex-1 gap-1.5">
              <FieldLabel htmlFor="customers-client">請求先</FieldLabel>
              <NativeSelect
                id="customers-client"
                className="w-full"
                value={clientId ?? ""}
                disabled={task.busy}
                onChange={(event) => {
                  setError("")
                  setPicked(Number(event.target.value))
                }}
              >
                {!client && (
                  <NativeSelectOption value="" disabled>
                    選択してください
                  </NativeSelectOption>
                )}
                {clients.map(({ id, name }) => (
                  <NativeSelectOption key={id} value={id}>
                    {name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Button
              variant="outline"
              disabled={task.busy}
              onClick={() => onSettings(clientId ?? null)}
            >
              <SettingsIcon data-icon="inline-start" />
              請求先の設定
            </Button>
          </div>
          <Notice>CSVは1口座につき1行。ExcelのCSV（Shift-JIS・UTF-8）を使えます。</Notice>
          {!client ? null : customers === undefined ? (
            <Loading>請求元の口座を読み込んでいます…</Loading>
          ) : customers === null ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>登録口座を読み込めませんでした</EmptyTitle>
                <EmptyDescription>顧客マスターを開き直してください。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <h3 className="text-sm font-semibold">請求元の登録口座　{customers.length}件</h3>
              {customers.length ? (
                <Records
                  label={`${client.name}に請求する会社の登録口座`}
                  columns={COLUMNS}
                  rows={customers.map((customer) => ({
                    key: `${customer.customer_id} ${customer.bank_code} ${customer.branch_code} ${customer.account_type} ${customer.account_number}`,
                    cells: [
                      customer.customer_id,
                      customer.customer_name,
                      accountText(customer),
                      customer.account_holder_kana,
                    ],
                  }))}
                />
              ) : (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>登録口座がありません</EmptyTitle>
                    <EmptyDescription>
                      ひな形に請求元の口座を入力し、CSVを取り込んでください。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            </>
          )}
        </>
      )}
    </Modal>
  )
}
