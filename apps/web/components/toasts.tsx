import { toast } from "sonner"

import { ApiError, messageOf } from "@/lib/api"

/** ダイアログの外で起きた失敗を知らせる。版や台帳が古い場合は、その場で読み直せるようにする。 */
export function showError(error: unknown) {
  const stale = error instanceof ApiError && error.status === 409
  toast.error(messageOf(error), {
    duration: 8000,
    action: stale ? { label: "再読み込み", onClick: () => window.location.reload() } : undefined,
  })
}
