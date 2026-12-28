import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"
import { defineConfig, globalIgnores } from "eslint/config"

export default defineConfig([
  nextTs,
  { files: ["apps/web/**"], extends: [nextVitals], settings: { next: { rootDir: "apps/web" } } },
  {
    rules: { "@typescript-eslint/no-unused-vars": ["warn", { ignoreRestSiblings: true }] },
  },
  {
    // 台帳、AIのSDK、秘密情報を扱う処理を、ブラウザに送るコードへ混ぜない。
    files: ["apps/web/{app,components/**,hooks,lib}/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(node:|@/server/|@invoice/(?!(schemas|core/list)$))",
              message: "画面で使える共通処理は @invoice/schemas と @invoice/core/list だけです。",
            },
          ],
        },
      ],
    },
  },
  globalIgnores(["**/.next/**", "**/next-env.d.ts"]),
])
