/** 画面とAPIのすべての応答に付ける。応答はブラウザに保存させず、ほかのサイトに埋め込ませない。 */
export const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self'; frame-ancestors 'none'; " +
    "object-src 'none'; base-uri 'none'; form-action 'self'",
}

export const REFUSED = "ローカルの確認画面から操作してください。"

/** 同じPCで開いたこの画面か、curl などのコマンドからの要求だけを通す。 */
export function isLocal({ method, headers, url }: Request): boolean {
  // Next.js は request.url を起動時のアドレスから作る。要求が名乗る Host はその確認の対象になる。
  const { port, pathname, search } = new URL(url)
  const host = headers.get("host")
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false
  // ほかのサイトのフォームやリンクからは付けられないヘッダーを、変更の条件にする。
  if (method !== "GET") {
    if (headers.get("x-invoice-request") !== "1") return false
  } else if (/^\/(?:invoices\/[0-9]+)?$/.test(pathname + search)) {
    // 画面そのものは、ほかのサイトに置いたリンクからも開ける。
    return true
  }
  const origin = headers.get("origin")
  const site = headers.get("sec-fetch-site")
  return (
    (origin === null || origin === `http://${host}`) &&
    (site === null || site === "none" || site === "same-origin")
  )
}
