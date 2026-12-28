"use client"

import { useRef } from "react"
import type { Status, Summary } from "@invoice/schemas"
import {
  BanknoteIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  ClockIcon,
  FileOutputIcon,
} from "lucide-react"

import type { Question } from "@/components/confirm"
import { Badge } from "@/components/ui/badge"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { STATUS_LABELS } from "@/lib/format"
import { cn } from "@/lib/utils"

const STYLES = {
  draft: { variant: "warning", icon: ClockIcon },
  approved: { variant: "success", icon: CircleCheckIcon },
  exported: { variant: "info", icon: FileOutputIcon },
  paid: { variant: "outline", icon: BanknoteIcon },
} as const
const STATUSES = Object.keys(STATUS_LABELS) as Status[]

type Current = Pick<Summary, "status" | "can_restore_exported">

/** 選ぶと何が起きるか。選べない状態には、先に必要な操作を示す。 */
function outcome(
  { status, can_restore_exported: restorable }: Current,
  next: Status,
  unsaved: boolean
): { hint: string; blocked?: boolean } {
  if (next === status) return { hint: "現在の状態" }
  if (next === "draft") {
    return { hint: status === "approved" ? "確認を取り消して編集する" : "編集できる状態に戻す" }
  }
  if (next === "approved") return { hint: "原本・口座・振込額を確認する" }
  if (unsaved) return { hint: "先に変更を保存してください", blocked: true }
  if (next === "paid") return { hint: "支払いの記録だけを付ける（振込はしない）" }
  if (status === "approved") return { hint: "全銀ファイルを作成する" }
  if (status === "paid" && restorable) return { hint: "支払い済みの記録を取り消す" }
  return { hint: "先に「確認済み」にしてください", blocked: true }
}

interface StatusMenuProps {
  /** 一覧では、どの請求書の状態かを読み上げる。 */
  name?: string
  current: Current
  unsaved?: boolean
  disabled?: boolean
  align?: "start" | "end"
  onSelect: (status: Status) => void
}

/** 請求書の状態と、次に選べる状態。確認やファイルの作成が必要なものは、選んだ後の画面で行う。 */
export function StatusMenu({
  name,
  current,
  unsaved = false,
  disabled,
  align = "start",
  onSelect,
}: StatusMenuProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const chosen = useRef<Status | null>(null)
  const { variant, icon: Icon } = STYLES[current.status]
  const label = STATUS_LABELS[current.status]

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Badge
          asChild
          variant={variant}
          className="h-7 gap-1.5 px-2.5 font-semibold hover:border-current/50 disabled:opacity-60 max-xs:px-2 max-xs:text-[11px] data-open:border-current/50"
        >
          <button
            ref={trigger}
            type="button"
            aria-label={["状態を変更", label, name].filter(Boolean).join("　")}
          >
            <Icon aria-hidden="true" className="size-3.5! max-[400px]:hidden" />
            {label}
            <ChevronDownIcon aria-hidden="true" />
          </button>
        </Badge>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        collisionPadding={8}
        className="w-72 max-w-[calc(100vw-16px)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
          // 続けて開くダイアログが、閉じた後にこのボタンへ戻れるようにする。
          const status = chosen.current
          chosen.current = null
          if (status) onSelect(status)
        }}
      >
        <DropdownMenuLabel>状態</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={current.status}
          onValueChange={(value) => {
            if (value !== current.status) chosen.current = value as Status
          }}
        >
          {STATUSES.map((status) => {
            const { hint, blocked } = outcome(current, status, unsaved)
            const ItemIcon = STYLES[status].icon
            return (
              <DropdownMenuRadioItem
                key={status}
                value={status}
                disabled={blocked}
                className="items-start py-2 data-disabled:text-muted-foreground data-disabled:opacity-100"
              >
                <ItemIcon aria-hidden="true" className="mt-0.5" />
                <span className="grid gap-0.5">
                  <span className={cn(!blocked && "font-medium")}>{STATUS_LABELS[status]}</span>
                  <span className="text-xs text-muted-foreground">{hint}</span>
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 作成済みの全銀ファイルは、請求書の状態を変えても銀行側で取り消されない。 */
export function exportedNote(batchId: number): string {
  return `作成済みの全銀ファイル（出力 #${batchId}）は取り消されません。再び出力すると、二重に振り込むおそれがあります。`
}

/** 状態だけを変える前に確かめる内容。確認済みへの変更とファイルの作成は、それぞれの画面で確かめる。 */
export function statusQuestion(
  { status, batch_id: batchId }: Pick<Summary, "status" | "batch_id">,
  next: Status,
  /** 一覧では、どの請求書を変えるのかを示す。 */
  name?: string
): Question {
  const lines = (...values: (string | false | undefined)[]) =>
    [name && `対象　${name}`, ...values].filter(Boolean).join("\n")
  if (next === "paid") {
    return {
      title: "支払い済みにしますか？",
      description: lines(
        "支払いが済んだことを記録するだけで、振込は行いません。全銀出力の対象から外れます。",
        status === "draft" && "この請求書は、口座と振込額の確認を完了していません。"
      ),
      action: "支払い済みにする",
    }
  }
  if (next === "exported") {
    return {
      title: "出力済みに戻しますか？",
      description: lines("支払い済みの記録を取り消します。全銀ファイルは新しく作成しません。"),
      action: "出力済みに戻す",
    }
  }
  return {
    title: "要確認に戻しますか？",
    description: lines(
      status === "paid" && "支払い済みの記録を取り消します。",
      "全銀出力するには、もう一度確認を完了してください。",
      batchId !== null
        ? exportedNote(batchId)
        : status === "paid" && "支払いが済んでいる場合は、二重に支払うおそれがあります。"
    ),
    action: "要確認に戻す",
  }
}
