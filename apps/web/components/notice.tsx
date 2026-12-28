import { CircleAlertIcon, CircleCheckIcon, InfoIcon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { cn } from "@/lib/utils"

const ICONS = {
  default: InfoIcon,
  success: CircleCheckIcon,
  warning: CircleAlertIcon,
  destructive: CircleAlertIcon,
}

interface NoticeProps {
  tone?: keyof typeof ICONS
  title?: React.ReactNode
  /** 操作の結果として後から現れる案内だけを読み上げる。 */
  live?: boolean
  className?: string
  children?: React.ReactNode
}

export function Notice({ tone = "default", title, live, className, children }: NoticeProps) {
  const Icon = ICONS[tone]
  return (
    <Alert
      variant={tone}
      role={tone === "destructive" ? "alert" : live ? "status" : undefined}
      className={cn("shrink-0", className)}
    >
      <Icon aria-hidden="true" />
      {title && <AlertTitle>{title}</AlertTitle>}
      {children && (
        <AlertDescription className="leading-relaxed wrap-anywhere whitespace-pre-line">
          {children}
        </AlertDescription>
      )}
    </Alert>
  )
}
