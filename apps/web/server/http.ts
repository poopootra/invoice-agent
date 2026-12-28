import { describe } from "@invoice/core/agent"
import { ValidationError } from "@invoice/schemas"

import { SECURITY_HEADERS } from "./local"

export type Body = Record<string, unknown>

export function send(
  content: string | Buffer,
  type: string,
  { status = 200, download = "" } = {}
): Response {
  return new Response(Buffer.from(content), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": type,
      ...(download && { "Content-Disposition": `attachment; filename="${download}"` }),
    },
  })
}

export function json(data: unknown, status = 200): Response {
  return send(JSON.stringify(data), "application/json; charset=utf-8", { status })
}

const STATUS = new Map([
  ["conflict", 409],
  ["invalid", 400],
  ["not_found", 404],
])

/**
 * 例外を、画面に表示する文とHTTPステータスに置き換える。
 *
 * 例外の文や付属の値は、問い合わせの内容として口座やパスを含むことがある。Next.js は投げられた
 * 例外をすべて記録するため、ここで止め、想定外の不具合も発生した場所だけを端末に残す。
 */
export function explain(error: unknown): { message: string; status: number } {
  const problem = describe(error)
  if (!problem) {
    const stack = error instanceof Error ? (error.stack ?? "") : ""
    const places = stack.split("\n").filter((line) => /^\s+at /.test(line))
    console.error(["APIの処理に失敗しました。", ...places].join("\n"))
    return { message: "処理に失敗しました。", status: 500 }
  }
  const status = STATUS.get(problem.code) ?? 500
  return { message: status === 404 ? "指定されたデータが見つかりません。" : problem.error, status }
}

/** 本文を読む前に、種類と申告されたサイズを確かめる。 */
export async function readBody(request: Request, type: string, limit: number): Promise<Buffer> {
  const [media = ""] = (request.headers.get("content-type") ?? "").split(";")
  if (media.trim().toLowerCase() !== type) {
    throw new ValidationError("リクエスト形式が正しくありません。")
  }
  const declared = request.headers.get("content-length") ?? ""
  const length = /^[0-9]+$/.test(declared) ? Number(declared) : 0
  if (length < 1 || length > limit) {
    const size = (limit / 1024).toLocaleString("en-US")
    throw new ValidationError(`入力サイズを確認してください。上限は${size} KiBです。`)
  }
  const content = await request.arrayBuffer().catch(() => null)
  if (content?.byteLength !== length) throw new ValidationError("読み込みが中断されました。")
  return Buffer.from(content)
}

function isObject(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export async function readJson(request: Request): Promise<Body> {
  const content = await readBody(request, "application/json", 256 * 1024)
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content))
  } catch {
    throw new ValidationError("入力データを読み込めません。")
  }
  if (!isObject(body)) throw new ValidationError("JSONオブジェクトが必要です。")
  return body
}
