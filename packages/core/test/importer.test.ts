/** CLIと画面で共通の取り込みと追加読取。AIには接続せず、ワーカーの応答だけを差し替える。 */
import assert from "node:assert/strict"
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { registerHooks } from "node:module"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { worker } from "@invoice/ai"
import { LookupError, ValidationError, type Data } from "@invoice/schemas"
import { blankData, loadSchema } from "@invoice/schemas/server"
import { compare, ingest } from "../src/importer"
import { applicationRoot, loadSettings } from "../src/settings"
import { Store } from "../src/store"
import { digestOf, refused, sqlite, temporaryFolder } from "./ledger-fixture"

type Request = Parameters<typeof worker.run>[1]

const FIXTURES = fileURLToPath(new URL("../../../tests/fixtures/", import.meta.url))
const DEMO = join(FIXTURES, "demo.pdf")
const MASKED = join(FIXTURES, "masked.pdf")
const PNG_SIGNATURE = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
const AI = { mode: "ai" } as const
const MANUAL = { mode: "manual" } as const

/** 空の検証用台帳と、ChatGPT を選んだ設定。 */
function prepare(t: TestContext) {
  const folder = temporaryFolder(t)
  const settings = loadSettings({ root: folder, demo: true }).with({
    database: join(folder, "demo.sqlite3"),
    provider: "chatgpt",
    model: "",
    antigravity_mode: "cli",
    project: "",
    location: "global",
  })
  const store = new Store(settings.database, { demo: true })
  const schema = loadSchema(settings.schema_file)
  const blank = blankData(schema)
  /** 見本のPDFを、別の名前で置いた場所。 */
  const place = (name: string, source = DEMO) => {
    const path = join(folder, name)
    copyFileSync(source, path)
    return path
  }
  return { folder, settings, store, schema, blank, place }
}

/** AIの応答を差し替え、渡された依頼とページ画像を記録する。 */
function answer(t: TestContext, reply: () => Data) {
  const received: { request: Request; pages: Buffer[] }[] = []
  t.mock.method(worker, "run", async (_root: string, request: Request) => {
    received.push({ request, pages: request.images.map((path) => readFileSync(path)) })
    return { data: reply() }
  })
  return received
}

test("手入力ではAIの処理を読み込まず、空欄の下書きを登録する", async (t) => {
  const { folder, settings, store, blank, place } = prepare(t)
  const loaded: string[] = []
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      loaded.push(specifier)
      return next(specifier, context)
    },
  })
  t.after(() => hooks.deregister())
  for (const [index, [source, count]] of (
    [
      [DEMO, 1],
      [MASKED, 2],
    ] as const
  ).entries()) {
    const path = place(`${count}ページ.PDF`, source)
    const link = join(folder, `link${count}.pdf`)
    symlinkSync(path, link)
    const id = index + 1
    assert.deepEqual(await ingest(store, settings, link, MANUAL), [id, true])
    const invoice = store.get(id)
    assert.deepEqual(invoice.data, blank)
    assert.deepEqual(
      [invoice.status, invoice.pages, invoice.provider, invoice.source_path],
      ["draft", count, "手入力", path]
    )
    for (let page = 1; page <= count; page++) {
      const image = await store.page(id, page)
      assert.deepEqual(image.subarray(0, 8), PNG_SIGNATURE)
    }
    await assert.rejects(async () => store.page(id, count + 1), LookupError)
  }
  assert.ok(!loaded.includes("@invoice/ai"))

  // 確認の方法が正しければ、AIを使うときに初めて読み込まれる。
  answer(t, () => blank)
  await compare(store, settings, 1)
  assert.ok(loaded.includes("@invoice/ai"))
})

test("AIには全ページの画像とスキーマだけを順に渡し、同じ内容のPDFは読み直さない", async (t) => {
  const { folder, settings, store, schema, blank, place } = prepare(t)
  const data = { ...blank, issuer: "株式会社あおば映像", total: 720 }
  const received = answer(t, () => data)
  const original = place("取引先の原本.pdf", MASKED)
  assert.deepEqual(await ingest(store, settings, original, AI), [1, true])
  assert.deepEqual(await ingest(store, settings, place("copy.PDF", MASKED), AI), [1, false])

  assert.equal(received.length, 1)
  const [{ request, pages } = assert.fail()] = received
  assert.equal(pages.length, 2)
  assert.deepEqual(pages, [await store.page(1, 1), await store.page(1, 2)])
  assert.notDeepEqual(pages[0], pages[1])
  assert.deepEqual(request.schema, schema)
  assert.equal(request.provider, "chatgpt")
  const sent = JSON.stringify(request)
  for (const text of [folder, "取引先の原本", "sqlite3"]) assert.ok(!sent.includes(text), text)
  const invoice = store.get(1)
  assert.deepEqual(invoice.extracted, data)
  assert.equal(invoice.provider, "ChatGPT / Codex")
  assert.equal(store.summaries().length, 1)
})

test("同じPDFを同時に取り込んでも、AIへ送るのは1回だけにする", async (t) => {
  const { settings, store, blank, place } = prepare(t)
  const received = answer(t, () => blank)
  const paths = [place("a.pdf"), place("b.pdf"), place("c.pdf", MASKED)]
  assert.deepEqual(await Promise.all(paths.map((path) => ingest(store, settings, path, AI))), [
    [1, true],
    [1, false],
    [2, true],
  ])
  assert.equal(received.length, 2)
})

test("読めないPDFと誤った抽出結果は登録せず、続く取り込みは処理する", async (t) => {
  const { folder, settings, store, schema, blank, place } = prepare(t)
  const broken = join(folder, "broken.pdf")
  for (const [content, message] of [
    ["not PDF", "PDFを認識できません。ファイルの形式を確認してください。"],
    ["%PDF-1.4\n", "破損"],
  ] as const) {
    writeFileSync(broken, content)
    await assert.rejects(ingest(store, settings, broken, MANUAL), refused(message))
  }
  for (const path of [join(folder, "missing.pdf"), folder]) {
    await assert.rejects(
      ingest(store, settings, path, MANUAL),
      refused("PDFを開けません。保存場所とアクセス権限を確認してください。")
    )
  }
  for (const name of ["請求書.txt", "請求書\n.pdf"]) {
    await assert.rejects(
      ingest(store, settings, place(name), MANUAL),
      refused("PDFファイルの名前を確認してください。")
    )
  }

  answer(t, () => ({ ...blank, tax_breakdown: [{ rate: 10, base: 500 }] }))
  const path = place("invoice.pdf")
  const custom = { ...schema, title: "指定したスキーマ" }
  const supplied = { ...blank, total: 720 }
  const [failed, registered] = await Promise.allSettled([
    ingest(store, settings, path, AI),
    ingest(store, settings, path, { mode: "json", supplied, schema: custom }),
  ])
  assert.equal(failed.status, "rejected")
  assert.ok(refused("tax_breakdown.0")(failed.reason))
  assert.deepEqual(registered, { status: "fulfilled", value: [1, true] })
  const invoice = store.get(1)
  assert.equal(invoice.provider, "JSON取込")
  assert.deepEqual(invoice.data, supplied)
  assert.deepEqual(invoice.schema, custom)

  await assert.rejects(
    ingest(store, settings, place("other.pdf", MASKED), { mode: "json" }),
    refused("取り込み方法を選択してください。")
  )
  assert.equal(store.summaries().length, 1)
})

test("AIが読む間に差し替えられた原本は登録しない", async (t) => {
  const { settings, store, blank, place } = prepare(t)
  const path = place("invoice.pdf")
  answer(t, () => {
    copyFileSync(MASKED, path)
    return blank
  })
  await assert.rejects(ingest(store, settings, path, AI), refused("内容が変わって"))
  assert.deepEqual(store.summaries(), [])
})

test("原本フォルダを指定した取り込みは、照合したPDFだけを登録する", async (t) => {
  const { folder, settings, store, place } = prepare(t)
  const root = join(folder, "originals")
  mkdirSync(root)
  const path = place("originals/invoice.pdf")
  const outside = place("outside.pdf")
  symlinkSync(outside, join(root, "link.pdf"))
  const expected_digest = digestOf(readFileSync(DEMO))
  const options = { ...MANUAL, root, expected_digest }

  await assert.rejects(
    ingest(store, settings, path, { ...MANUAL, root }),
    refused("原本フォルダでPDFを照合してください。")
  )
  for (const [source, digest] of [
    [path, digestOf(readFileSync(MASKED))],
    [outside, expected_digest],
    [join(root, "link.pdf"), expected_digest],
  ] as const) {
    await assert.rejects(
      ingest(store, settings, source, { ...options, expected_digest: digest }),
      ValidationError
    )
  }
  assert.deepEqual(store.summaries(), [])
  assert.deepEqual(await ingest(store, settings, path, options), [1, true])
  assert.equal(store.get(1).source_path, path)
})

test("移動した原本を取り込み直すと、編集内容を残して場所だけを更新する", async (t) => {
  const { folder, settings, store, place } = prepare(t)
  const source = place("原本.pdf")
  await ingest(store, settings, source, MANUAL)
  const { data } = store.get(1)
  store.save(1, { revision: 1, data, amount: 100, memo: "編集済み", approve: false })

  // 元の場所にも原本があれば、参照先を変えない。
  const copy = place("別名.pdf")
  assert.deepEqual(await ingest(store, settings, copy, MANUAL), [1, false])
  assert.equal(store.get(1).source_path, source)

  const moved = join(folder, "移動後.pdf")
  renameSync(source, moved)
  assert.match(store.get(1).source_error ?? "", /移動・削除/)
  await assert.rejects(async () => store.page(1, 1), refused("移動・削除"))
  assert.deepEqual(await ingest(store, settings, moved, MANUAL), [1, false])
  const { memo, source_path, source_error } = store.get(1)
  assert.deepEqual([memo, source_path, source_error], ["編集済み", moved, null])

  // 原本もページ画像も、台帳やほかの場所に複製しない。
  store.close()
  assert.deepEqual(readdirSync(folder).sort(), ["demo.sqlite3", "別名.pdf", "移動後.pdf"])
  const ledger = readFileSync(settings.database)
  for (const signature of [PNG_SIGNATURE, "%PDF-"]) assert.ok(!ledger.includes(signature))
})

test("以前の台帳が持つページ画像は、原本を照合できたときだけ消す", async (t) => {
  const { settings, store, place } = prepare(t)
  await ingest(store, settings, place("invoice.pdf"), MANUAL)
  store.close()
  // 原本の場所を記録していない以前の台帳を、移行した直後の状態。
  const images = () => sqlite(settings.database, (db) => db.prepare("SELECT * FROM pages").all())
  sqlite(settings.database, (db) => {
    db.exec("UPDATE invoices SET source_path=NULL")
    db.prepare("INSERT INTO pages VALUES (1, 1, ?)").run(Buffer.from("old image"))
  })
  const reopened = new Store(settings.database, { demo: true })
  assert.deepEqual(await reopened.page(1, 1), Buffer.from("old image"))
  await ingest(reopened, settings, place("other.pdf", MASKED), MANUAL)
  assert.equal(images().length, 1)

  const source = place("found.pdf")
  assert.deepEqual(await ingest(reopened, settings, source, MANUAL), [1, false])
  assert.equal(reopened.get(1).source_path, source)
  assert.deepEqual(images(), [])
  assert.deepEqual((await reopened.page(1, 1)).subarray(0, 8), PNG_SIGNATURE)
})

test("追加の読取は、同じページとスキーマを別のAIに渡し、編集値を変えない", async (t) => {
  const { settings, store, schema, blank, place } = prepare(t)
  const claude = settings.using("claude")
  await ingest(store, settings, place("invoice.pdf", MASKED), MANUAL)
  store.save(1, {
    revision: 1,
    data: { ...blank, issuer: "手修正" },
    amount: 100,
    memo: "変更",
    approve: false,
  })

  let reply: Data = { ...blank, total: 500 }
  const received = answer(t, () => reply)
  await compare(store, claude, 1)
  const [{ request, pages } = assert.fail()] = received
  assert.equal(request.provider, "claude")
  assert.deepEqual(request.schema, schema)
  assert.deepEqual(pages, [await store.page(1, 1), await store.page(1, 2)])
  assert.ok(!JSON.stringify(request).includes("手修正"))
  const invoice = store.get(1)
  assert.deepEqual(invoice.extracted, blank)
  assert.deepEqual(
    [invoice.data.issuer, invoice.amount, invoice.memo, invoice.revision],
    ["手修正", 100, "変更", 2]
  )
  assert.equal(invoice.readings.Claude?.total, 500)

  reply = { total: "bad" }
  await assert.rejects(compare(store, claude, 1), ValidationError)
  assert.deepEqual(store.get(1).readings, invoice.readings)
  await assert.rejects(compare(store, claude, 99), LookupError)
})

test("AIの処理には、アプリのフォルダと設定中の送信先を渡す", async (t) => {
  const { settings, store, blank, place } = prepare(t)
  const run = t.mock.method(worker, "run", async () => ({ data: blank }))
  const vertex = settings.with({
    provider: "antigravity",
    antigravity_mode: "sdk",
    project: "test-project",
    location: "asia-northeast1",
    model: "test-model",
  })
  await ingest(store, vertex, place("invoice.pdf"), AI)
  const [root, request] = run.mock.calls[0]?.arguments as unknown as [string, Request]
  assert.equal(root, applicationRoot())
  const { provider, antigravity_mode, project, location, model } = request
  assert.deepEqual(
    { provider, antigravity_mode, project, location, model },
    {
      provider: "antigravity",
      antigravity_mode: "sdk",
      project: "test-project",
      location: "asia-northeast1",
      model: "test-model",
    }
  )
  assert.equal(store.get(1).provider, "Google Vertex AI · test-model")
})
