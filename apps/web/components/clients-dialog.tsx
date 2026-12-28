"use client"

import { useEffect, useEffectEvent, useState } from "react"
import type { Client, Sender } from "@invoice/schemas"
import { PlusIcon } from "lucide-react"
import { toast } from "sonner"

import { DISCARD, useConfirm } from "@/components/confirm"
import { Modal } from "@/components/modal"
import { Records } from "@/components/records"
import { useTask } from "@/components/task"
import { showError } from "@/components/toasts"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { ValueField } from "@/components/value-field"
import { api, ApiError } from "@/lib/api"
import {
  draftOf,
  inputOf,
  isChanged,
  latestClients,
  problemOf,
  SENDER_FIELDS,
  tidy,
  type ClientDraft,
  type ClientInput,
} from "@/lib/clients"
import { accountText } from "@/lib/format"

const COLUMNS = [{ title: "請求先" }, { title: "依頼人" }, { title: "操作" }]

/** 請求先の設定と顧客マスターに共通する受け渡し。 */
export interface ClientDialogProps {
  clients: Client[]
  /** 絞り込み中か表示中の会社。1社に決まらなければ null。 */
  initialId: number | null
  demo: boolean
  /** 再照合で請求書が変わるため、編集中の内容を破棄してよいかを確かめる。 */
  onLeave: () => Promise<boolean>
  /** 台帳を変えた後に、請求先を含む一覧を読み直す。 */
  onReplaced: () => Promise<void>
  onClose: () => void
}

/** 請求先ごとの会社名・別名・依頼人。一覧で会社を選んでから1社ずつ編集する。 */
export function ClientsDialog({
  clients,
  initialId,
  demo,
  onLeave,
  onReplaced,
  onClose,
}: ClientDialogProps) {
  const task = useTask()
  const { busy, setError } = task
  const confirm = useConfirm()
  const [saved, setSaved] = useState<Client[]>([])
  // 会社と入力を組で持ち、片方だけが別の会社に替わらないようにする。会社は編集を始めた時の版。
  const [editing, setEditing] = useState<{ client: Client | null; draft: ClientDraft } | null>(
    () => {
      const client = clients.find(({ id }) => id === initialId) ?? null
      return client || !clients.length ? { client, draft: draftOf(client, demo) } : null
    }
  )
  const known = latestClients(clients, saved)
  const dirty = editing !== null && isChanged(editing.draft, editing.client, demo)

  /** 保存していない入力を確かめてから、編集中の会社を離れる。 */
  async function leave(next: () => void) {
    const name = editing?.client?.name
    const description = name
      ? `「${name}」の設定で入力した内容は元に戻せません。`
      : "入力した請求先の内容は元に戻せません。"
    if (dirty && !(await confirm({ ...DISCARD, description }))) return
    setError("")
    next()
  }

  useUnsavedGuard(dirty && !busy, () => void leave(onClose))

  async function save(client: Client | null, input: ClientInput) {
    if (client && client.name !== input.name) {
      const alias = input.aliases.includes(client.name)
        ? ""
        : `\n元の会社名を別名に残さないと、「${client.name}」宛ての請求書が未分類になることがあります。`
      const renamed = await confirm({
        title: `会社名を「${input.name}」に変更しますか？`,
        description: `「${client.name}」の顧客マスターと依頼人を引き継ぎます。別の会社を登録する場合は、請求先一覧から追加してください。${alias}`,
        action: "会社名を変更",
      })
      if (!renamed) return
    }
    if (!(await onLeave())) return
    let result: Client
    try {
      result = await (client ? api.updateClient({ ...client, ...input }) : api.createClient(input))
    } catch (error) {
      // 別の画面で変更されていたら、一覧に戻った時に最新の内容から編集し直せるようにする。
      if (error instanceof ApiError && error.status === 409) await onReplaced().catch(showError)
      throw error
    }
    setSaved((clients) => [...clients, result])
    // 保存は済んでいる。一覧の更新に失敗しても、保存の失敗とは表示しない。
    await onReplaced().catch(showError)
    setEditing(null)
    toast(`「${result.name}」を保存しました。`)
  }

  if (editing) {
    const { client, draft } = editing
    const edit = (change: Partial<ClientDraft>) => {
      if (!busy) setEditing({ client, draft: { ...draft, ...change } })
    }
    return (
      <Modal
        title={client ? "請求先を編集" : "請求先を追加"}
        description={client?.name}
        task={task}
        onClose={() => void leave(onClose)}
        footer={
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void leave(known.length ? () => setEditing(null) : onClose)}
            >
              {known.length ? "請求先一覧" : "キャンセル"}
            </Button>
            <Button type="submit" form="client-form" disabled={busy || (client !== null && !dirty)}>
              {busy && <Spinner data-icon="inline-start" />}
              保存
            </Button>
          </>
        }
      >
        <form
          id="client-form"
          noValidate
          autoComplete="off"
          className="flex flex-col gap-6"
          onBlur={() => edit(tidy(draft))}
          onSubmit={(event) => {
            event.preventDefault()
            const ready = tidy(draft)
            const problem = problemOf(ready, demo)
            edit(ready)
            if (problem) {
              const field = event.currentTarget.elements.namedItem(problem.field)
              if (field instanceof HTMLElement) field.focus()
              setError(problem.message)
              return
            }
            void task.run(() => save(client, inputOf(ready, demo)))
          }}
        >
          <FieldGroup className="gap-3">
            <ValueField
              name="name"
              spec={{ title: "会社名", type: "string" }}
              value={draft.name}
              onChange={(value) => edit({ name: String(value) })}
              empty=""
            />
            <ValueField
              name="aliases"
              spec={{ title: "別名（1行に1つ）", type: "string" }}
              value={draft.aliases}
              onChange={(value) => edit({ aliases: String(value) })}
              long
              empty=""
            />
            <FieldDescription className="text-xs">
              請求書の宛名が会社名か別名と一致すると、この請求先に自動で割り当てます。
            </FieldDescription>
          </FieldGroup>
          <FieldSet className="gap-3" aria-describedby="client-sender-note">
            <FieldLegend variant="label" className="mb-1.5">
              依頼人
            </FieldLegend>
            <FieldDescription id="client-sender-note" className="text-xs">
              全銀ファイルに記録する振込元の名義と出金口座です。後から登録できますが、全銀出力には必要です。
            </FieldDescription>
            <FieldGroup className="grid grid-cols-2 gap-3 max-xs:grid-cols-1">
              {Object.entries(SENDER_FIELDS).map(([name, spec]) => (
                <ValueField
                  key={name}
                  name={name}
                  spec={spec}
                  value={draft.sender[name as keyof Sender]}
                  onChange={(value) => edit({ sender: { ...draft.sender, [name]: String(value) } })}
                  readOnly={demo && name === "bank_code"}
                  empty=""
                />
              ))}
            </FieldGroup>
          </FieldSet>
        </form>
      </Modal>
    )
  }

  return (
    <Modal
      title="請求先の設定"
      size="medium"
      onClose={onClose}
      footer={
        <Button onClick={() => setEditing({ client: null, draft: draftOf(null, demo) })}>
          <PlusIcon data-icon="inline-start" />
          請求先を追加
        </Button>
      }
    >
      <Records
        label="請求先"
        columns={COLUMNS}
        rows={known.map((client) => ({
          key: client.id,
          cells: [
            <div key="name">
              <strong className="font-semibold">{client.name}</strong>
              {client.aliases.length > 0 && (
                <span className="block text-xs text-muted-foreground">
                  別名　{client.aliases.join("、")}
                </span>
              )}
            </div>,
            client.sender
              ? `${client.sender.name_kana}　${client.sender.client_code}\n${accountText(client.sender)}`
              : "未設定",
            <div key="edit">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditing({ client, draft: draftOf(client, demo) })}
              >
                編集<span className="sr-only">（{client.name}）</span>
              </Button>
            </div>,
          ],
        }))}
      />
    </Modal>
  )
}

/** 保存していない入力がある間は、ページの終了とブラウザの「戻る」で黙って閉じない。 */
function useUnsavedGuard(active: boolean, onBack: () => void) {
  const back = useEffectEvent(onBack)
  useEffect(() => {
    if (!active) return
    const here = window.location.href
    const unload = (event: BeforeUnloadEvent) => event.preventDefault()
    const pop = (event: PopStateEvent) => {
      // 画面の切り替えより先に受け取って止め、URLを戻してから確かめる。
      event.stopImmediatePropagation()
      window.history.pushState(null, "", here)
      back()
    }
    window.addEventListener("beforeunload", unload)
    window.addEventListener("popstate", pop, { capture: true })
    return () => {
      window.removeEventListener("beforeunload", unload)
      window.removeEventListener("popstate", pop, { capture: true })
    }
  }, [active])
}
