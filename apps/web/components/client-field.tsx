"use client"

import { useId } from "react"
import type { Client, Match } from "@invoice/schemas"
import { SettingsIcon } from "lucide-react"

import { Notice } from "@/components/notice"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"

interface ClientFieldProps {
  title: string
  clients: Client[]
  /** 照合で決まった請求先。null は未分類、undefined は照合の返答待ち。 */
  clientId: number | null | undefined
  clientName: string | null
  /** 編集中の宛名。登録名にすると、その会社に決まる。 */
  value: string | null
  /** 取り込んだ時に読み取った宛名。訂正しても変わらない。 */
  extracted: string | null
  readOnly: boolean
  onChange: (name: string) => void
}

/** 支払う請求先。登録済みの会社から選んで訂正し、読み取った宛名は選んだ後も確かめられるようにする。 */
export function ClientField({
  title,
  clients,
  clientId,
  clientName,
  value,
  extracted,
  readOnly,
  onChange,
}: ClientFieldProps) {
  const id = useId()
  const selected =
    clientId === undefined ? (clients.find(({ name }) => name === value)?.id ?? null) : clientId
  const unassigned = clientId === null
  return (
    <Field className="col-span-full min-w-0 gap-1.5">
      <FieldLabel htmlFor={id} className="text-[13px] text-muted-foreground">
        {title}
      </FieldLabel>
      {readOnly ? (
        <Input
          id={id}
          name="recipient"
          readOnly
          className="h-10 bg-background read-only:bg-muted"
          value={clientName ?? "未分類"}
        />
      ) : (
        <NativeSelect
          id={id}
          name="recipient"
          aria-invalid={unassigned || undefined}
          aria-describedby={`${id}-source`}
          className="w-full bg-background [&>select]:h-10"
          value={selected ?? ""}
          onChange={(event) => {
            const client = clients.find((client) => client.id === Number(event.target.value))
            if (client) onChange(client.name)
          }}
        >
          {selected === null && (
            <NativeSelectOption value="" disabled>
              {!clients.length
                ? "登録済みの会社がありません"
                : unassigned
                  ? "未分類（支払う会社を選択）"
                  : "支払う会社を選択"}
            </NativeSelectOption>
          )}
          {clients.map((client) => (
            <NativeSelectOption key={client.id} value={client.id}>
              {client.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      <FieldDescription id={`${id}-source`} className="text-xs wrap-anywhere">
        取り込み時の宛名　{extracted ?? "記載なし"}
      </FieldDescription>
    </Field>
  )
}

interface UnassignedNoticeProps {
  registered: boolean
  value: string | null
  /** 宛名の照合結果。 */
  match: Match | null
  readOnly: boolean
  onSettings: () => void
}

/** 請求先を1社に決められず、口座の照合も支払いも進められない時の案内。 */
export function UnassignedNotice({
  registered,
  value,
  match,
  readOnly,
  onSettings,
}: UnassignedNoticeProps) {
  // 複数の会社に当てはまる時は、サーバーが候補の会社名を返す。
  const candidates = match?.status === "ambiguous" && match.message
  return (
    <Notice tone="warning" title="請求先が未分類です" live>
      {candidates ||
        (value
          ? `「${value}」は、登録済みの会社にありません。`
          : "請求書の宛名がないため、請求先を決められません。")}
      {readOnly || candidates
        ? ""
        : registered
          ? "支払う会社を選んでください。登録されていない会社は、設定で追加できます。"
          : "設定で、支払う会社を登録してください。"}
      <Button type="button" variant="outline" size="sm" className="mt-2 flex" onClick={onSettings}>
        <SettingsIcon data-icon="inline-start" />
        請求先の設定を開く
      </Button>
    </Notice>
  )
}
