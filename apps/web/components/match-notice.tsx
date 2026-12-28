import type { Match } from "@invoice/schemas"
import { CircleCheckIcon } from "lucide-react"

import { Notice } from "@/components/notice"
import { Badge } from "@/components/ui/badge"
import { isMatched } from "@/lib/format"

interface MatchNoticeProps {
  match: Match
  /** 振込先のタブでは、登録顧客と出力に使う名義まで示す。 */
  detailed?: boolean
}

/** 顧客マスターとの照合結果。判定はサーバーの値をそのまま使う。 */
export function MatchNotice({ match, detailed }: MatchNoticeProps) {
  const matched = isMatched(match.status)
  if (match.status === "matched" && !detailed) {
    return (
      <Badge role="status" variant="secondary">
        <CircleCheckIcon data-icon="inline-start" aria-hidden="true" />
        顧客マスターと一致
      </Badge>
    )
  }
  const title = !matched
    ? "振込先を要確認"
    : match.status === "matched"
      ? "顧客マスターと一致"
      : "登録名義に統一"
  const lines = [
    match.status === "matched" ? null : match.message,
    detailed && match.customer
      ? `${match.customer.customer_id}　${match.customer.customer_name}\n${
          matched ? "出力名義" : "登録名義"
        }　${match.customer.account_holder_kana}`
      : null,
  ].filter(Boolean)
  return (
    <Notice tone={matched ? "success" : "warning"} title={title} live>
      {lines.length ? lines.join("\n") : null}
    </Notice>
  )
}
