import { NextResponse, type NextRequest } from "next/server"

import { isLocal, REFUSED, SECURITY_HEADERS } from "@/server/local"

/** Next.js が書き出すスクリプトだけを nonce で許可する。 */
function pagePolicy(): string {
  // 開発中の React は、エラーの発生箇所を示すために eval を使う。
  const debug = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""
  return [
    SECURITY_HEADERS["Content-Security-Policy"],
    `script-src 'self' 'nonce-${crypto.randomUUID()}'${debug}`,
    // 画面部品がスクロール固定や通知のために style 要素を追加する。
    "style-src 'self' 'unsafe-inline'",
  ].join("; ")
}

/** 画面と静的ファイルも、APIと同じく、このPCで開いた画面からの要求だけに返す。 */
export function proxy(request: NextRequest) {
  if (!isLocal(request)) {
    return NextResponse.json({ error: REFUSED }, { status: 403, headers: SECURITY_HEADERS })
  }
  // Next.js は、要求に付けたポリシーから nonce を読み取る。
  const policy = { "Content-Security-Policy": pagePolicy() }
  const headers = new Headers({ ...Object.fromEntries(request.headers), ...policy })
  return NextResponse.next({ request: { headers }, headers: { ...SECURITY_HEADERS, ...policy } })
}

// APIは、本文を複製しないように route handler の中で検査する。
export const config = { matcher: "/((?!api/).*)" }
