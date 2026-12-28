import {
  getRewrittenUrl,
  unstable_doesMiddlewareMatch as doesMatch,
  unstable_getResponseFromNextConfig as applyConfig,
} from "next/experimental/testing/server"
import { NextRequest } from "next/server"
import { expect, test } from "vitest"

import nextConfig from "../next.config"
import { config, proxy } from "../proxy"

const BASE = "http://127.0.0.1:8765"
const CROSS_SITE = { "Sec-Fetch-Site": "cross-site" }

function open(path: string, headers: Record<string, string> = {}) {
  return proxy(new NextRequest(BASE + path, { headers: { Host: "127.0.0.1:8765", ...headers } }))
}

test.each(["/", "/invoices/12"])("%s は、ほかのサイトのリンクからも開く", (path) => {
  const response = open(path, CROSS_SITE)
  expect(response.status).toBe(200)
  expect(response.headers.get("Cache-Control")).toBe("no-store")

  const policy = response.headers.get("Content-Security-Policy")
  expect(policy).toMatch(/; script-src 'self' 'nonce-[0-9a-f-]{36}'; /)
  expect(policy).toContain("frame-ancestors 'none'")
  // Next.js は、この要求ヘッダーから自身のスクリプトに付ける nonce を読み取る。
  expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy)
  expect(open(path).headers.get("Content-Security-Policy")).not.toBe(policy)
})

test("画面のファイルは、ほかのサイトや別のホスト名に渡さない", async () => {
  for (const path of ["/_next/static/chunks/app.js", "/icon.svg?v=1", "/?q=1", "/invoices/x"]) {
    expect(open(path).status, path).toBe(200)
    expect(open(path, { Host: "localhost:8765" }).status, path).toBe(200)
    expect(open(path, CROSS_SITE).status, path).toBe(403)
    expect(open(path, { Origin: "https://example.invalid" }).status, path).toBe(403)
  }
  for (const Host of ["example.invalid:8765", "127.0.0.1:9000", "127.0.0.1"]) {
    expect(open("/", { Host }).status, Host).toBe(403)
  }
  const refused = open("/", { Host: "example.invalid:8765" })
  expect(refused.headers.get("Cache-Control")).toBe("no-store")
  expect(await refused.json()).toEqual({ error: "ローカルの確認画面から操作してください。" })
})

test("API以外のすべてのURLを検査する", () => {
  for (const url of ["/", "/invoices/1", "/_next/static/chunks/app.js", "/icon.svg", "/apis"]) {
    expect(doesMatch({ config, nextConfig, url }), url).toBe(true)
  }
  // APIは route handler の中で同じ検査をする。
  expect(doesMatch({ config, nextConfig, url: "/api/invoices/1" })).toBe(false)
})

test("詳細のURLだけを、一覧と同じページで開く", async () => {
  const rewritten = async (path: string) =>
    getRewrittenUrl(await applyConfig({ url: BASE + path, nextConfig }))
  expect(await rewritten("/invoices/12")).toBe(`${BASE}/`)
  for (const path of ["/invoices/", "/invoices/x", "/invoices/1/pages", "/api/invoices/1"]) {
    expect(await rewritten(path), path).toBeNull()
  }
})
