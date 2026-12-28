import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { userInfo } from "node:os"
import { basename, dirname, join } from "node:path"
import { after, before, describe, test, type TestContext } from "node:test"

import type { SourceFile } from "@invoice/schemas"

import {
  MAX_PDF_BYTES,
  browseFolders,
  fingerprint,
  listPdfs,
  locatePdfs,
  sourceFolder,
  verifiedPdf,
} from "@invoice/pdf"
import { refuses, temporaryFolder } from "./fixture.ts"

const PDF = Buffer.from("%PDF-1.7\ninvoice one")
const CHANGED_PDF = Buffer.from("%PDF-1.7\ninvoice two")
const DIGEST = fingerprint(PDF)
const LINUX = process.platform === "linux"

class Sources {
  readonly directory: string
  readonly root: string

  constructor(t: TestContext) {
    this.directory = temporaryFolder(t)
    this.root = join(this.directory, "請求書")
    mkdirSync(this.root)
  }

  write(relative: string, content = PDF): string {
    const path = join(this.root, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    return path
  }

  /** フォルダの外にあるPDF。 */
  outside(): string {
    const path = join(this.directory, "外部.pdf")
    writeFileSync(path, PDF)
    return path
  }

  /** 場所を確かめた直後に、別の処理がフォルダを外へ移し、リンクに置き換えた状態にする。 */
  swapAfterCheck(t: TestContext, folder: string): void {
    const moved = join(this.directory, "outside")
    const { native } = realpathSync
    t.mock.method(realpathSync, "native", (path: string) => {
      const checked = native(path)
      if (!existsSync(moved)) {
        renameSync(folder, moved)
        symlinkSync(moved, folder)
      }
      return checked
    })
  }
}

function entry(relative: string, content = PDF) {
  return { relative, size: content.length, digest: fingerprint(content) }
}

function pathsOf(files: SourceFile[]): (string | undefined)[] {
  return files.map((file) => ("path" in file ? file.path : undefined))
}

/** すべて断られ、原本の場所を1件も返さない。 */
function errorsOf(files: SourceFile[]): string[] {
  return files.map((file) => {
    assert.ok(!("path" in file), JSON.stringify(file))
    return file.error ?? ""
  })
}

function temporaryHome(t: TestContext, folder: string): void {
  const { HOME } = process.env
  process.env.HOME = folder
  t.after(() => {
    process.env.HOME = HOME
  })
}

// macOSには /proc がなく、開き方が異なる。同じ条件をどちらの開き方でも満たすこと。
for (const platform of new Set([process.platform, "darwin"])) {
  describe(`原本の照合（${platform}）`, () => {
    const original = Object.getOwnPropertyDescriptor(process, "platform") ?? {}
    before(() => Object.defineProperty(process, "platform", { ...original, value: platform }))
    after(() => Object.defineProperty(process, "platform", original))

    test("フォルダの指定は、前後の空白・リンク・ホームを解決する", (t) => {
      const { directory, root } = new Sources(t)
      const alias = join(directory, "alias")
      symlinkSync(root, alias)
      assert.equal(sourceFolder(`  ${alias}/  `), root)
      assert.equal(sourceFolder(`${root}//./`), root)
      assert.equal(sourceFolder(`${alias}/../請求書`), root)
      temporaryHome(t, directory)
      assert.equal(sourceFolder("~/請求書"), root)
      assert.equal(sourceFolder(`~${userInfo().username}`), directory)
    })

    test("使えないフォルダの指定を、理由とともに断る", (t) => {
      const sources = new Sources(t)
      const { directory, root } = sources
      const file = sources.write("原本.pdf")
      symlinkSync("loop", join(directory, "loop"))
      const cases: [unknown, string][] = [
        [" ", "入力"],
        [null, "入力"],
        [1, "入力"],
        ["請求書", "絶対パス"],
        [join(directory, "missing"), "見つかりません"],
        [file, "フォルダではありません"],
        [join(file, "下位"), "フォルダではありません"],
        ["/", "ルート"],
        ["/../", "ルート"],
        [join(directory, "loop"), "開けません"],
        ["~いない利用者/請求書", "開けません"],
        [`${directory}/bad\0path`, "開けません"],
      ]
      for (const [value, message] of cases) refuses(() => sourceFolder(value), message)
      if (process.getuid?.() !== 0) {
        chmodSync(root, 0o300)
        refuses(() => sourceFolder(root), "アクセス権限")
        chmodSync(root, 0o700)
      }
    })

    test("直下の通常のフォルダだけを、名前の順に表示する", (t) => {
      const { directory, root } = new Sources(t)
      for (const name of ["b", "A", "c", ".hidden"]) mkdirSync(join(root, name))
      writeFileSync(join(root, "原本.pdf"), PDF)
      symlinkSync(directory, join(root, "link"))
      const children = ["A", "b", "c"].map((name) => ({ name, path: join(root, name) }))
      assert.deepEqual(browseFolders(root), { folder: root, parent: directory, children })
      temporaryHome(t, join(root, "b"))
      assert.deepEqual(browseFolders(""), { folder: join(root, "b"), parent: root, children: [] })
      const top = browseFolders("/")
      assert.equal(top.parent, null)
      assert.ok(top.children.every(({ name, path }) => path === `/${name}`))
      refuses(() => browseFolders("."), "絶対パス")
      refuses(() => browseFolders(undefined), "入力")
    })

    test("選んだフォルダの途中から始まる相対パスを照合し、入力の順に返す", (t) => {
      const sources = new Sources(t)
      const path = sources.write("2026/取引先/12月/明細.PDF")
      const fromRoot = "請求書/2026/取引先/12月/明細.PDF"
      const nested = "取引先/12月/明細.PDF"
      const [first, missing, last] = locatePdfs(sources.root, [
        entry(nested),
        entry("不足/明細.PDF"),
        entry(fromRoot),
      ])
      assert.deepEqual(first, { relative: nested, path, digest: DIGEST })
      assert.match(missing?.error ?? "", /見つかりません/)
      assert.deepEqual(last, { relative: fromRoot, path, digest: DIGEST })
    })

    test("同じ名前のPDFを、内容とフォルダで見分ける", (t) => {
      const sources = new Sources(t)
      const first = sources.write("一社/原本.pdf")
      const second = sources.write("二社/原本.pdf", CHANGED_PDF)
      assert.deepEqual(
        pathsOf(locatePdfs(sources.root, [entry("原本.pdf"), entry("原本.pdf", CHANGED_PDF)])),
        [first, second]
      )
      sources.write("三社/原本.pdf")
      const [ambiguous, exact] = locatePdfs(sources.root, [
        entry("原本.pdf"),
        entry("一社/原本.pdf"),
      ])
      assert.match(ambiguous?.error ?? "", /複数/)
      assert.deepEqual(pathsOf([exact ?? { relative: "", error: "" }]), [first])
    })

    test("相対パスと照合用の値の誤りを、1件ずつ断る", (t) => {
      const sources = new Sources(t)
      sources.write("原本.pdf")
      const valid = entry("原本.pdf")
      const invalid = [
        ...[
          "/原本.pdf",
          "../原本.pdf",
          "下位/../原本.pdf",
          "./原本.pdf",
          "下位//原本.pdf",
          "下位\\原本.pdf",
          "C:/原本.pdf",
          "原\0本.pdf",
          "原本.pdf/",
          "原本.txt",
          "",
        ].map((relative) => entry(relative)),
        { ...valid, size: true },
        { ...valid, size: -1 },
        { ...valid, size: PDF.length + 0.5 },
        { ...valid, size: String(PDF.length) },
        { ...valid, digest: DIGEST.toUpperCase() },
        { ...valid, digest: [DIGEST] },
        { relative: "原本.pdf" },
      ]
      const result = locatePdfs(sources.root, invalid)
      assert.deepEqual(
        result.map(({ relative }) => relative),
        invalid.map(({ relative }) => relative)
      )
      for (const error of errorsOf(result)) assert.match(error, /照合情報/)
      const [unnamed, usable] = locatePdfs(sources.root, [null, valid])
      assert.deepEqual(unnamed, { relative: "", error: "PDFのファイル名を確認してください。" })
      assert.equal(usable?.error, undefined)
      for (const malformed of [undefined, {}, [], [{}], [{ relative: 1 }]]) {
        refuses(() => locatePdfs(sources.root, malformed), "一覧")
      }
    })

    test("隠しファイル・リンク・上限を超えるファイルは照合しない", (t) => {
      const sources = new Sources(t)
      const { directory, root } = sources
      sources.write(".hidden/原本.pdf")
      sources.write(".原本.pdf")
      mkdirSync(join(directory, "outside"))
      const outside = join(directory, "outside/外部.pdf")
      writeFileSync(outside, PDF)
      symlinkSync(outside, join(root, "link.pdf"))
      symlinkSync(join(directory, "outside"), join(root, "link"))
      truncateSync(sources.write("large.pdf"), MAX_PDF_BYTES + 1)
      errorsOf(
        locatePdfs(root, [
          ...["原本.pdf", ".原本.pdf", "link.pdf", "外部.pdf", "link/外部.pdf"].map((name) =>
            entry(name)
          ),
          { ...entry("large.pdf"), size: MAX_PDF_BYTES + 1 },
          { ...entry("large.pdf"), size: MAX_PDF_BYTES },
        ])
      )
    })

    test("確かめた後にリンクへ差し替えられた原本フォルダを開かない", (t) => {
      const sources = new Sources(t)
      sources.write("原本.pdf")
      sources.swapAfterCheck(t, sources.root)
      refuses(() => locatePdfs(sources.root, [entry("原本.pdf")]), "フォルダを開けません")
    })

    test("PDFかフォルダを、相対パスでも絶対パスでも指定できる", (t) => {
      const sources = new Sources(t)
      const { root } = sources
      const second = sources.write("取引先/12月/明細.PDF", CHANGED_PDF)
      const first = sources.write("取引先/11月.pdf")
      sources.write("原本.pdf")
      sources.write("取引先/メモ.txt")
      const expected = [
        { relative: "取引先/11月.pdf", path: first, digest: DIGEST },
        { relative: "取引先/12月/明細.PDF", path: second, digest: fingerprint(CHANGED_PDF) },
      ]
      for (const value of ["取引先", " 取引先/ ", "./取引先", join(root, "取引先")]) {
        assert.deepEqual(listPdfs(root, value), expected)
      }
      assert.deepEqual(listPdfs(root, second), expected.slice(1))
      assert.deepEqual(
        listPdfs(root, "").map(({ relative }) => relative),
        ["原本.pdf", "取引先/11月.pdf", "取引先/12月/明細.PDF"]
      )
      temporaryHome(t, root)
      assert.deepEqual(listPdfs(root, "~/取引先"), expected)
    })

    test("一覧は原本フォルダの外へ出ず、隠しファイルとリンクを含めない", (t) => {
      const sources = new Sources(t)
      const { directory, root } = sources
      const path = sources.write("取引先/原本.pdf")
      sources.write("取引先/.非表示/原本.pdf")
      sources.write("取引先/.原本.pdf")
      sources.write("メモ.txt")
      mkdirSync(join(root, "空"))
      const outside = sources.outside()
      symlinkSync(outside, join(root, "取引先/link.pdf"))
      symlinkSync(directory, join(root, "link"))
      assert.deepEqual(pathsOf(listPdfs(root, "取引先")), [path])
      for (const value of [
        "../外部.pdf",
        "取引先/../../外部.pdf",
        "取引先/../取引先",
        outside,
        directory,
        `${root}の控え`,
        "/",
        "link",
        "link/外部.pdf",
        "取引先/link.pdf",
        "取引先/.非表示",
        "取引先/.原本.pdf",
        "メモ.txt",
        "不足.pdf",
        "原\0本.pdf",
        "~いない利用者",
        null,
      ]) {
        refuses(() => listPdfs(root, value), "原本フォルダの中")
      }
      refuses(() => listPdfs(root, "空"), "PDFがありません")
    })

    test("使えないPDFは理由とともに返し、件数の上限を超えたら断る", (t) => {
      const sources = new Sources(t)
      sources.write("a.pdf", Buffer.from("not a PDF"))
      truncateSync(sources.write("b.pdf"), MAX_PDF_BYTES + 1)
      const usable = sources.write("c.pdf")
      const [broken, large, last] = listPdfs(sources.root, "")
      assert.match(errorsOf(broken ? [broken] : [])[0] ?? "", /認識できません/)
      assert.match(errorsOf(large ? [large] : [])[0] ?? "", /25MB/)
      assert.deepEqual(last, { relative: "c.pdf", path: usable, digest: DIGEST })
      for (let number = 1; number <= 500; number++) sources.write(`多数/${number}.pdf`)
      assert.equal(listPdfs(sources.root, "多数").length, 500)
      sources.write("多数/下位/501.pdf")
      refuses(() => listPdfs(sources.root, "多数"), "500件を超えて")
    })

    test("登録時と同じ内容のときだけ原本を読み込む", (t) => {
      const sources = new Sources(t)
      const path = sources.write("明細/原本.PDF")
      assert.deepEqual(verifiedPdf(path, DIGEST, sources.root), PDF)
      assert.deepEqual(verifiedPdf(path, DIGEST), PDF)
      for (const content of [CHANGED_PDF, Buffer.from("bad PDF")]) {
        writeFileSync(path, content)
        refuses(() => verifiedPdf(path, DIGEST, sources.root), "内容が変わって")
      }
      truncateSync(path, MAX_PDF_BYTES + 1)
      refuses(() => verifiedPdf(path, DIGEST), "内容が変わって")
      rmSync(path)
      refuses(() => verifiedPdf(path, DIGEST, sources.root), "移動・削除")
    })

    test("外にある原本、リンク、別の書き方のパスを開かない", (t) => {
      const sources = new Sources(t)
      const { directory, root } = sources
      const path = sources.write("folder/原本.pdf")
      const outside = sources.outside()
      const link = join(root, "link.pdf")
      symlinkSync(outside, link)
      symlinkSync(directory, join(root, "link"))
      symlinkSync(path, join(root, "internal.pdf"))
      mkdirSync(join(root, "フォルダ.pdf"))
      // 書き込む相手がいない名前付きパイプでも、待ち続けずに断る。
      execFileSync("mkfifo", [join(root, "パイプ.pdf")])
      for (const value of [
        "原本.pdf",
        `${root}/./folder/原本.pdf`,
        `${root}/folder/../folder/原本.pdf`,
        `${path}/`,
        sources.write(".hidden/原本.pdf"),
        outside,
        link,
        join(root, "link", basename(outside)),
        join(root, "internal.pdf"),
        join(root, "フォルダ.pdf"),
        join(root, "パイプ.pdf"),
        sources.write("原本.txt"),
        `${root}/原\0本.pdf`,
        null,
      ]) {
        refuses(() => verifiedPdf(value, DIGEST, root), "開けません")
      }
      refuses(() => verifiedPdf(link, DIGEST), "開けません")
      for (const digest of ["invalid digest", `${DIGEST}\n`, null]) {
        refuses(() => verifiedPdf(path, digest, root), "開けません")
      }
    })

    test("確かめた後に途中のフォルダがリンクへ差し替えられた原本を開かない", (t) => {
      const sources = new Sources(t)
      const path = sources.write("folder/原本.pdf")
      sources.swapAfterCheck(t, dirname(path))
      refuses(() => verifiedPdf(path, DIGEST, sources.root), "開けません")
    })

    test("UTF-8で表せない名前のPDFは、場所を渡さずに知らせる", { skip: !LINUX }, (t) => {
      const { root } = new Sources(t)
      const unreadable = (name: string) =>
        Buffer.concat([Buffer.from(`${root}/`), Buffer.from([0x90, 0xbf]), Buffer.from(name)])
      writeFileSync(unreadable(".pdf"), PDF)
      mkdirSync(unreadable(""))
      writeFileSync(unreadable("/原本.pdf"), PDF)
      const files = listPdfs(root, "")
      assert.equal(files.length, 2)
      for (const error of errorsOf(files)) assert.match(error, /名前を確認/)
      errorsOf(
        locatePdfs(
          root,
          files.map(({ relative }) => entry(relative))
        )
      )
    })

    test("途中でやめたときも、開いたフォルダとPDFを残さない", { skip: !LINUX }, (t) => {
      const sources = new Sources(t)
      const path = sources.write("a/b/原本.pdf")
      for (let number = 0; number <= 500; number++) sources.write(`c/d/${number}.pdf`)
      const count = () => readdirSync("/proc/self/fd").length
      const opened = count()
      refuses(() => listPdfs(sources.root, ""), "500件")
      refuses(() => verifiedPdf(join(sources.root, "a/x/原本.pdf"), DIGEST), "開けません")
      locatePdfs(sources.root, [entry("原本.pdf"), entry("不足.pdf")])
      verifiedPdf(path, DIGEST)
      assert.equal(count(), opened)
    })
  })
}

test("開いた直後に元へ戻されても、別の場所のPDFを読まない", (t) => {
  const sources = new Sources(t)
  const path = sources.write("原本.pdf")
  const outside = sources.outside()
  const original = Object.getOwnPropertyDescriptor(process, "platform") ?? {}
  t.after(() => {
    Object.defineProperty(process, "platform", original)
    t.mock.reset()
    syncBuiltinESMExports()
  })
  Object.defineProperty(process, "platform", { ...original, value: "darwin" })
  const { openSync } = fs
  const opened = t.mock.method(fs, "openSync", (file: string, flags: number) =>
    openSync(file === path ? outside : file, flags)
  )
  syncBuiltinESMExports()
  refuses(() => verifiedPdf(path, DIGEST), "開けません")
  assert.equal(opened.mock.callCount(), 1)
})
