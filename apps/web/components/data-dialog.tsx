"use client"

import type { Invoice } from "@invoice/schemas"
import { CopyIcon } from "lucide-react"
import { toast } from "sonner"

import { Modal } from "@/components/modal"
import { Notice } from "@/components/notice"
import { Button } from "@/components/ui/button"

interface DataDialogProps {
  invoice: Pick<Invoice, "id" | "data">
  dirty: boolean
  onClose: () => void
}

/** CLIの show と同じ、保存済みの構造化データ。 */
export function DataDialog({ invoice, dirty, onClose }: DataDialogProps) {
  const text = JSON.stringify(invoice.data, null, 2)
  return (
    <Modal
      title="構造化データ（JSON）"
      size="medium"
      onClose={onClose}
      footer={
        <Button
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text)
              toast("JSONをコピーしました。口座情報の取り扱いに注意してください。")
            } catch {
              toast.error("コピーできませんでした。表示を選択してコピーしてください。")
            }
          }}
        >
          <CopyIcon data-icon="inline-start" />
          コピー
        </Button>
      }
    >
      <Notice tone={dirty ? "warning" : "default"}>
        {dirty
          ? "保存済みの内容です。画面で編集中の値は、保存すると反映されます。"
          : `請求書 #${invoice.id} の保存済みの内容です。口座情報を含みます。`}
      </Notice>
      <pre
        role="region"
        tabIndex={0}
        aria-label="構造化データ"
        className="overflow-auto rounded-md border bg-muted p-4 font-mono text-xs leading-relaxed outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {text}
      </pre>
    </Modal>
  )
}
