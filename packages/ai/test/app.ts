/** 抽出の途中で強制終了させる、アプリの代わり。 */
import { extract } from "@invoice/ai"

import { png, ROOT, SCHEMA } from "./fixture.ts"

await extract([png(1)], SCHEMA, { provider: "claude", root: ROOT })
