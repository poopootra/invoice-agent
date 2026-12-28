"use client"

import { useEffect, useRef, type RefObject } from "react"
import { XIcon } from "lucide-react"

import { IconButton } from "@/components/icon-button"
import { Notice } from "@/components/notice"
import type { Task } from "@/components/task"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

const WIDTHS = {
  small: "sm:max-w-[540px]",
  medium: "sm:max-w-[780px]",
  large: "sm:max-w-[920px]",
  full: "sm:max-w-[1120px]",
}

interface ModalProps {
  title: string
  description?: string
  size?: keyof typeof WIDTHS
  task?: Pick<Task, "busy" | "error">
  footer?: React.ReactNode
  /** 閉じた後に元の場所ではなく、修正する入力欄などへ移る場合に設定する。 */
  afterCloseRef?: RefObject<(() => void) | null>
  /** 元の場所が操作の結果で消えた時に、画面の見出しの代わりに移る場所。 */
  fallbackRef?: RefObject<HTMLElement | null>
  onClose: () => void
  children: React.ReactNode
}

// ダイアログを開く前に操作していた場所。続けて別のダイアログを開いても、最初の場所を保つ。
let opener: HTMLElement | null = null

/** 見出しと操作を固定し、内容だけを送るダイアログ。処理中は閉じない。 */
export function Modal({
  title,
  description,
  size = "small",
  task,
  footer,
  afterCloseRef,
  fallbackRef,
  onClose,
  children,
}: ModalProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  const busy = task?.busy ?? false

  // 同じダイアログで次の段階へ進んだときも、読み上げと操作の位置を先頭に戻す。
  useEffect(() => {
    const active = document.activeElement
    if (!opener && active instanceof HTMLElement && active !== document.body) opener = active
    heading.current?.focus()
  }, [title])

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-busy={busy}
        {...(description ? {} : { "aria-describedby": undefined })}
        className={cn(
          "flex max-h-[92dvh] w-[94vw] max-w-none flex-col gap-0 overflow-hidden p-0 shadow-2xl",
          busy && "cursor-progress",
          WIDTHS[size]
        )}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          heading.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (document.querySelector('[role="dialog"]')) return
          const origin = opener
          opener = null
          const next = afterCloseRef?.current
          if (afterCloseRef) afterCloseRef.current = null
          if (next) return next()
          // 元の場所が消えていれば、続きの操作か画面の見出しから始められるようにする。
          const place = origin?.isConnected
            ? origin
            : (fallbackRef?.current ?? document.querySelector("main h1"))
          if (place instanceof HTMLElement) place.focus()
        }}
      >
        <DialogHeader className="shrink-0 flex-row items-center gap-3 border-b px-(--panel) py-3">
          <div className="min-w-0 flex-1">
            <DialogTitle
              ref={heading}
              tabIndex={-1}
              className="text-lg leading-snug font-semibold outline-none max-xs:text-base"
            >
              {title}
            </DialogTitle>
            {description && <DialogDescription className="mt-0.5">{description}</DialogDescription>}
          </div>
          <IconButton size="icon-sm" label="閉じる" disabled={busy} onClick={onClose}>
            <XIcon />
          </IconButton>
        </DialogHeader>
        <div className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-(--panel) py-5 max-md:py-4">
          {children}
        </div>
        {task?.error && (
          <div className="max-h-32 shrink-0 overflow-auto px-(--panel) pb-3">
            <Notice tone="destructive">{task.error}</Notice>
          </div>
        )}
        {footer && (
          <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end border-t px-(--panel) py-3">
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
