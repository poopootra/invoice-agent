import Link from "next/link"

import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/components/ui/empty"

export default function NotFound() {
  return (
    <Empty className="min-h-dvh">
      <EmptyHeader>
        <EmptyTitle>ページが見つかりません</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild>
          <Link href="/" prefetch={false}>
            請求書一覧を開く
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  )
}
