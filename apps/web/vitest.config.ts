import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const server = ["tests/{api*,proxy,serve}.test.ts"]

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    // 画面のテストは1件ごとに、一時台帳を開いた実際のAPIを使う。
    testTimeout: 20_000,
    hookTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: {
          name: "画面",
          environment: "jsdom",
          include: ["tests/**/*.test.{ts,tsx}"],
          exclude: server,
          setupFiles: ["tests/setup.ts"],
        },
      },
      { extends: true, test: { name: "サーバー", environment: "node", include: server } },
    ],
  },
})
