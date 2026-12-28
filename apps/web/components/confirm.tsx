"use client"

import { createContext, use, useCallback, useMemo, useRef, useState } from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

export interface Question {
  title: string
  description?: string
  action: string
  destructive?: boolean
}

type Confirm = (question: Question) => Promise<boolean>

const ConfirmContext = createContext<{ confirm: Confirm; dismiss: () => void }>({
  confirm: () => Promise.resolve(false),
  dismiss: () => {},
})

export function useConfirm(): Confirm {
  return use(ConfirmContext).confirm
}

export function useDismissConfirm() {
  return use(ConfirmContext).dismiss
}

export const DISCARD: Question = {
  title: "保存していない変更を破棄しますか？",
  description: "この請求書で入力した内容は元に戻せません。",
  action: "変更を破棄",
  destructive: true,
}

/** 確認の結果を Promise で返す。画面が閉じてフォーカスが戻った後に結果が決まる。 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [question, setQuestion] = useState<Question | null>(null)
  const [open, setOpen] = useState(false)
  const pending = useRef<{ resolve: (accepted: boolean) => void; origin: Element | null }>(null)
  const accepted = useRef(false)

  const confirm = useCallback<Confirm>((next) => {
    pending.current?.resolve(false)
    accepted.current = false
    return new Promise((resolve) => {
      pending.current = { resolve, origin: document.activeElement }
      setQuestion(next)
      setOpen(true)
    })
  }, [])

  const controls = useMemo(() => ({ confirm, dismiss: () => setOpen(false) }), [confirm])

  return (
    <ConfirmContext value={controls}>
      {children}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const request = pending.current
            pending.current = null
            if (request?.origin instanceof HTMLElement && request.origin.isConnected) {
              request.origin.focus()
            }
            request?.resolve(accepted.current)
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{question?.title}</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line">
              {question?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>キャンセル</AlertDialogCancel>
            <AlertDialogAction
              variant={question?.destructive ? "destructive" : "default"}
              onClick={() => {
                accepted.current = true
              }}
            >
              {question?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext>
  )
}
