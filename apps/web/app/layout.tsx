import type { Metadata } from "next"
import { connection } from "next/server"

import "./globals.css"

export const metadata: Metadata = { title: "請求書デスク" }

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // スクリプトを許可する nonce は要求ごとに変わるため、HTMLを作り置きしない。
  await connection()
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  )
}
