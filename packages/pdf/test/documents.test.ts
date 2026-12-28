import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout } from "node:timers/promises"
import { fileURLToPath } from "node:url"

import { LookupError } from "@invoice/schemas"

import { MAX_PAGES, MAX_PDF_BYTES, fingerprint, pdfFiles, readPdf, renderPdf } from "@invoice/pdf"
import { refused, refuses, temporaryFolder } from "./fixture.ts"

const FIXTURES = fileURLToPath(new URL("../../../tests/fixtures/", import.meta.url))
const DEMO = join(FIXTURES, "demo.pdf")
const MASKED = join(FIXTURES, "masked.pdf")
const PNG_SIGNATURE = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
const { PATH } = process.env

/** Poppler の代わりに実行されるコマンドを置いたフォルダだけを PATH にする。 */
function replacePoppler(t: TestContext, commands: Record<string, string>): string {
  const folder = temporaryFolder(t)
  for (const [name, script] of Object.entries(commands)) {
    writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`)
    chmodSync(join(folder, name), 0o700)
  }
  process.env.PATH = folder
  t.after(() => {
    process.env.PATH = PATH
  })
  return folder
}

test("配布する見本に、色の付いた注釈がない", () => {
  // 原本の色を変えず、全ページを通常のRGB描画で検査する。
  for (const [file, pages] of [
    [DEMO, 1],
    [MASKED, 2],
  ] as const) {
    for (let page = 1; page <= pages; page++) {
      const options = ["-f", String(page), "-singlefile", "-scale-to", "600"]
      const ppm = execFileSync("pdftoppm", [...options, file], { maxBuffer: 16 * 1024 * 1024 })
      const header = /^P6\n\d+ \d+\n255\n/.exec(ppm.subarray(0, 32).toString("latin1"))
      const pixels = ppm.subarray(header?.[0].length)
      assert.ok(header)
      let darkest = 255
      for (let index = 0; index < pixels.length; index += 3) {
        const [red = 0, green, blue] = pixels.subarray(index, index + 3)
        assert.ok(red === green && green === blue)
        darkest = Math.min(darkest, red)
      }
      assert.ok(darkest < 100)
    }
  }
})

test("フォルダの配下にあるPDFを、階層ごとの名前の順に返す", (t) => {
  const folder = temporaryFolder(t)
  for (const name of ["nested", "nested/a", ".hidden", "folder.pdf"]) mkdirSync(join(folder, name))
  const pdf = join(folder, "visible.PDF")
  const files = ["nested/a/2.pdf", "nested/a-1.pdf", "nested/two-pages.pdf"]
  for (const file of [...files, ".hidden/hidden.pdf", ".hidden.pdf"]) {
    copyFileSync(DEMO, join(folder, file))
  }
  copyFileSync(DEMO, pdf)
  symlinkSync(pdf, join(folder, "link.pdf"))
  symlinkSync(join(folder, "nested"), join(folder, "link"))
  writeFileSync(join(folder, "notes.txt"), "no invoice")

  const expected = [...files.map((file) => join(folder, file)), pdf]
  assert.deepEqual(pdfFiles(folder), expected)
  assert.deepEqual(pdfFiles(`${folder}/`), expected)
  assert.deepEqual(pdfFiles(join(folder, "link")), expected.slice(0, 3))
  if (process.getuid?.() !== 0) {
    chmodSync(join(folder, "nested/a"), 0)
    assert.deepEqual(pdfFiles(folder), expected.slice(1))
    chmodSync(join(folder, "nested/a"), 0o700)
  }
  for (const file of [pdf, join(folder, "link.pdf")]) assert.deepEqual(pdfFiles(file), [file])
  for (const name of [".hidden/absent.pdf", "notes.txt", "notes.txt/absent.pdf", "folder.pdf"]) {
    refuses(() => pdfFiles(join(folder, name)), "フォルダ")
  }
})

test("上限を超えるPDFは、上限の次の1バイトまでしか読まない", (t) => {
  const path = join(temporaryFolder(t), "large.pdf")
  copyFileSync(DEMO, path)
  assert.deepEqual(readPdf(path), readFileSync(DEMO))
  truncateSync(path, MAX_PDF_BYTES)
  assert.equal(readPdf(path).length, MAX_PDF_BYTES)
  assert.match(fingerprint(readPdf(path)), /^[0-9a-f]{64}$/)
  truncateSync(path, MAX_PDF_BYTES + 100)
  const pdf = readPdf(path)
  assert.equal(pdf.length, MAX_PDF_BYTES + 1)
  refuses(() => fingerprint(pdf), "25MB")
  refuses(() => fingerprint(Buffer.from("not PDF")), "形式")
})

test("全ページを順に、または指定したページだけを画像にする", async () => {
  const pdf = readPdf(MASKED)
  const pages = await renderPdf(pdf)
  assert.equal(pages.length, 2)
  for (const page of pages) {
    assert.ok(page.subarray(0, 8).equals(PNG_SIGNATURE))
    // 長い辺の大きさ。画像の幅と高さは、PNGの先頭に決まった位置で書かれている。
    assert.equal(Math.max(page.readUInt32BE(16), page.readUInt32BE(20)), 1950)
  }
  assert.notDeepEqual(pages[0], pages[1])
  assert.deepEqual([...(await renderPdf(pdf, 1)), ...(await renderPdf(pdf, 2))], pages)
  for (const page of [0, 3, 1.5, Number.NaN]) {
    await assert.rejects(renderPdf(pdf, page), LookupError)
  }
  for (const [content, message] of [
    ["not PDF", "形式"],
    ["%PDF-1.4\n", "破損"],
  ] as const) {
    await assert.rejects(renderPdf(Buffer.from(content)), refused(message))
  }
})

test("ページ数の上限は、画像にする前に確かめる", async (t) => {
  const pdf = readPdf(DEMO)
  const folder = replacePoppler(t, {
    pdfinfo: `echo "Pages:           ${MAX_PAGES + 1}"`,
    pdftoppm: ': > "$0.called"',
  })
  await assert.rejects(renderPdf(pdf), refused("ページに対応"))
  await assert.rejects(renderPdf(pdf, 1), refused("ページに対応"))
  assert.ok(!existsSync(join(folder, "pdftoppm.called")))
})

test("Poppler がないとき、失敗したとき、画像が得られないときを分けて知らせる", async (t) => {
  // どのコマンドもPDFを読まずに終わる。書き込みの失敗ではなく、終了の状態と出力で判断する。
  const pdf = Buffer.concat([readPdf(DEMO), Buffer.alloc(1024 * 1024)])
  replacePoppler(t, {})
  await assert.rejects(renderPdf(pdf), refused("インストール"))
  replacePoppler(t, { pdfinfo: "echo 'Pages: 1'" })
  await assert.rejects(renderPdf(pdf), refused("インストール"))
  replacePoppler(t, { pdfinfo: "echo 'Pages: 0'" })
  await assert.rejects(renderPdf(pdf), refused("ページに対応"))
  replacePoppler(t, { pdfinfo: "echo 'Title: 請求書'" })
  await assert.rejects(renderPdf(pdf), refused("ページに対応"))
  replacePoppler(t, { pdfinfo: "echo 'Pages: 2'", pdftoppm: "echo 'not PNG'" })
  await assert.rejects(renderPdf(pdf), refused("1ページ目を画像にできません"))
  replacePoppler(t, { pdfinfo: "echo 'Pages: 2'", pdftoppm: "exit 1" })
  await assert.rejects(renderPdf(pdf), refused("破損"))
})

test("描画の間もほかの処理を止めず、同時に頼まれた描画を並行して進める", async (t) => {
  const pdf = readPdf(DEMO)
  const image = join(temporaryFolder(t), "page.png")
  writeFileSync(image, PNG_SIGNATURE)
  // 描画は、2件とも始まったことをこのテストが見届けるまで終わらない。
  const folder = replacePoppler(t, {
    pdfinfo: "echo 'Pages: 1'",
    pdftoppm: `PATH='${PATH}'; : > "$0.$$.started"
for _ in $(seq 300); do [ -e "$0.go" ] && exec cat '${image}'; sleep 0.01; done; exit 1`,
  })
  const rendering = Promise.all([renderPdf(pdf), renderPdf(pdf, 1)])
  const started = () => readdirSync(folder).filter((name) => name.endsWith(".started"))
  while (started().length < 2) await setTimeout(5)
  writeFileSync(join(folder, "pdftoppm.go"), "")
  assert.deepEqual(await rendering, [[PNG_SIGNATURE], [PNG_SIGNATURE]])
})

test("画像の合計が48MBを超えたら断る", async (t) => {
  const pdf = readPdf(DEMO)
  const image = join(temporaryFolder(t), "page.png")
  const pdftoppm = `PATH='${PATH}'; cat '${image}'`
  writeFileSync(image, PNG_SIGNATURE)
  truncateSync(image, 25 * 1024 * 1024)
  replacePoppler(t, { pdfinfo: "echo 'Pages: 2'", pdftoppm })
  await assert.rejects(renderPdf(pdf), refused("48MB"))
  assert.equal((await renderPdf(pdf, 2)).length, 1)
  truncateSync(image, 49 * 1024 * 1024)
  await assert.rejects(renderPdf(pdf, 1), refused("48MB"))
})
