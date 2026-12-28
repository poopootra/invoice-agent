import { Suspense } from "react"

import { Desk } from "@/components/desk"

export default function Page() {
  return (
    <Suspense
      fallback={
        <p role="status" className="p-16 text-center text-muted-foreground">
          請求書デスクを開いています…
        </p>
      }
    >
      <Desk />
    </Suspense>
  )
}
