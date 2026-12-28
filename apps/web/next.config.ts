import { resolve } from "node:path"
import type { NextConfig } from "next"

const root = resolve(import.meta.dirname, "../..")

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // 同じPC内で使うため圧縮しない。URLの転送もせず、末尾に / を付けたAPIは404にする。
  compress: false,
  poweredByHeader: false,
  skipTrailingSlashRedirect: true,
  // 詳細のURLも一覧と同じページで開き、履歴の移動で入力中の画面を作り直さない。
  rewrites: async () => [{ source: "/invoices/:id([0-9]+)", destination: "/" }],
  // AIのSDKは、パッケージ内に置いた実行ファイルを自分の位置から探す。
  serverExternalPackages: [
    "@anthropic-ai/claude-agent-sdk",
    "@google/genai",
    "@openai/codex-sdk",
    "better-sqlite3",
  ],
  turbopack: {
    root,
    // 利用者が選んだフォルダを読むために出る警告。公開用に集めるファイルの話で、手元で動かす場合は関係しない。
    ignoreIssue: [{ path: "**/packages/**", title: /tracing of the whole project/ }],
  },
  outputFileTracingRoot: root,
  // 開発中も、確認した請求書の履歴を端末に残さない。
  logging: { incomingRequests: false },
  // next dev に AGENTS.md を書き換えさせず、更新の確認で外部に接続させない。
  agentRules: false,
  experimental: { agentUpgrade: false },
}

export default nextConfig
