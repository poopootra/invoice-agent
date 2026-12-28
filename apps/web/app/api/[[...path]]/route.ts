export const runtime = "nodejs"

/**
 * 取り込みの順番待ちと設定を全経路で共有するため、APIは1つの Route Handler で受ける。
 * 画面の作成（next build）で設定や台帳を読まないよう、処理は最初の要求で読み込む。
 */
async function handle(request: Request): Promise<Response> {
  const { respond } = await import("@/server/desk")
  return respond(request)
}

// 対応しない操作にも、同じローカル限定の検査を通してから答える。
export {
  handle as DELETE,
  handle as GET,
  handle as HEAD,
  handle as OPTIONS,
  handle as PATCH,
  handle as POST,
  handle as PUT,
}
