import { Spinner } from "@/components/ui/spinner"

export function Loading({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 py-2 text-[13px] text-muted-foreground">
      <Spinner role="presentation" aria-hidden="true" />
      {children}
    </p>
  )
}
