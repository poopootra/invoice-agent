/** ブラウザーで選択したPDFを、指定されたローカルフォルダの原本と照合する。 */

import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs"
import { homedir, userInfo } from "node:os"
import { basename, dirname } from "node:path"

import { ValidationError, type FolderListing, type SourceFile } from "@invoice/schemas"

import {
  MAX_PDF_BYTES,
  comparePaths,
  errorCode,
  fingerprint,
  isPdfName,
  readLimited,
} from "./documents.ts"

const MAX_LISTED = 500
const DIGEST = /^[0-9a-f]{64}$/
const FOLDER_ERROR = "元のフォルダを開けません。場所とアクセス権限を確認してください。"
const NOT_FOLDER = "指定したパスはフォルダではありません。"
const PATH_ERROR =
  "元のPDFを開けません。移動・削除やアクセス権限を確認し、PDFを選び直してください。"
const CHANGED_ERROR = "元のPDFの内容が変わっています。PDFを選び直してください。"
const LOCATION_ERROR = "原本フォルダの中にあるPDF、またはPDFが入ったフォルダを指定してください。"

const { O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants
/** 通過するだけなら一覧の権限はいらない。Node.js の定数にないため、Linuxの値を直接使う。 */
const O_PATH = 0o10000000

function fail(message: string): never {
  throw new ValidationError(message)
}

/** 重なった / と . を除く。「..」はリンク先によって意味が変わるため残す。 */
function normalized(path: string): string {
  const parts = path.split("/").filter((part) => part && part !== ".")
  return (path.startsWith("/") ? "/" : "") + parts.join("/")
}

/** 先頭の ~ をホームに置き換える。ほかの利用者のホームは対象にせず、undefined を返す。 */
function expanded(value: string): string | undefined {
  const path = normalized(value.trim())
  if (!path.startsWith("~")) return path
  const [user, ...rest] = path.split("/")
  if (user !== "~" && user !== `~${userInfo().username}`) return undefined
  return normalized([homedir(), ...rest].join("/"))
}

/** 指定されたフォルダの実際の場所を返す。シンボリックリンクは解決する。 */
export function sourceFolder(value: unknown, allowRoot = false): string {
  if (typeof value !== "string" || !value.trim()) {
    return fail("元のフォルダの絶対パスを入力してください。")
  }
  return resolveFolder(expanded(value) ?? fail(FOLDER_ERROR), allowRoot)
}

function resolveFolder(path: string, allowRoot = false): string {
  if (!path.startsWith("/")) fail("元のフォルダは絶対パスで指定してください。")
  let folder
  let isDirectory
  try {
    folder = realpathSync.native(path)
    isDirectory = statSync(folder).isDirectory()
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return fail("元のフォルダが見つかりません。保存場所を確認してください。")
    }
    return fail(errorCode(error) === "ENOTDIR" ? NOT_FOLDER : FOLDER_ERROR)
  }
  if (!isDirectory) fail(NOT_FOLDER)
  if (!allowRoot && folder === "/") {
    fail("ファイルシステムのルートは指定できません。PDFのあるフォルダを指定してください。")
  }
  try {
    accessSync(folder, constants.R_OK | constants.X_OK)
  } catch {
    fail(FOLDER_ERROR)
  }
  return folder
}

/** 指定場所の直下にある通常のフォルダだけを表示する。設定は変更しない。 */
export function browseFolders(value: unknown): FolderListing {
  const folder = sourceFolder(value === "" ? "~" : value, true)
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return fail(FOLDER_ERROR)
  }
  return {
    folder,
    parent: folder === "/" ? null : dirname(folder),
    children: entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map(({ name }) => ({ name, path: inside(folder, name) }))
      .sort((left, right) => comparePaths(left.name.toLowerCase(), right.name.toLowerCase())),
  }
}

function inside(folder: string, name: string): string {
  return folder === "/" ? `/${name}` : `${folder}/${name}`
}

/** folder から見た相対パス。配下になければ undefined。 */
function relativeTo(folder: string, path: string): string | undefined {
  if (path === folder) return ""
  const prefix = inside(folder, "")
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined
}

/** 相対パスの「..」も、隠しフォルダと同じ条件で除外される。 */
function isHidden(relative: string): boolean {
  return relative.split("/").some((part) => part.startsWith("."))
}

/**
 * 途中の階層も含め、シンボリックリンクをたどらずに開く。確認した後に差し替えられた場合も失敗する。
 * Linuxでは開いたフォルダを /proc/self/fd から指し、1階層ずつ進む。
 */
function openDirectly(path: string, flags: number): number {
  if (process.platform !== "linux") return openAndCompare(path, flags)
  const parts = path.split("/").filter(Boolean)
  const name = parts.pop() ?? "."
  let folder = openSync("/", O_PATH | O_DIRECTORY)
  try {
    for (const part of parts) {
      const child = openSync(`/proc/self/fd/${folder}/${part}`, O_PATH | O_DIRECTORY | O_NOFOLLOW)
      closeSync(folder)
      folder = child
    }
    return openSync(`/proc/self/fd/${folder}/${name}`, flags | O_NOFOLLOW)
  } finally {
    closeSync(folder)
  }
}

/** /proc がないOSでは、開いたものがリンクを含まないパスの先と同じかを後から確かめる。 */
function openAndCompare(path: string, flags: number): number {
  const fd = openSync(path, flags | O_NOFOLLOW)
  try {
    const [actual, expected] = [fstatSync(fd), lstatSync(path)]
    const same = actual.dev === expected.dev && actual.ino === expected.ino
    if (!same || realpathSync.native(path) !== path) throw new Error("The path was replaced.")
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function readRegularPdf(path: string): Buffer {
  const fd = openDirectly(path, O_RDONLY | O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) fail(PATH_ERROR)
    if (info.size > MAX_PDF_BYTES) fail(CHANGED_ERROR)
    return readLimited(fd)
  } finally {
    closeSync(fd)
  }
}

interface FoundPdf {
  path: string
  size: number
  /** 名前をUTF-8で表せる。表せないものは、台帳にも画面にも渡せない。 */
  readable: boolean
}

/** 隠しフォルダとシンボリックリンクを除き、配下のPDFの場所とサイズを返す。 */
function* walkPdfs(root: string): Generator<FoundPdf> {
  const fd = openDirectly(root, O_RDONLY | O_DIRECTORY)
  yield* walkOpened(fd, Buffer.from(root), { path: root, readable: true })
}

function* walkOpened(
  fd: number,
  path: Buffer,
  folder: Omit<FoundPdf, "size">
): Generator<FoundPdf> {
  const location = process.platform === "linux" ? Buffer.from(`/proc/self/fd/${fd}`) : path
  try {
    for (const entry of readdirSync(location, { withFileTypes: true, encoding: "buffer" })) {
      const name = entry.name.toString()
      if (name.startsWith(".")) continue
      const target = Buffer.concat([location, Buffer.from("/"), entry.name])
      const found = {
        path: inside(folder.path, name),
        readable: folder.readable && entry.name.equals(Buffer.from(name)),
      }
      if (entry.isDirectory()) {
        let child
        try {
          child = openSync(target, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
        } catch {
          continue
        }
        yield* walkOpened(child, target, found)
      } else if (isPdfName(name)) {
        const info = lstatSync(target, { throwIfNoEntry: false })
        if (info?.isFile()) yield { ...found, size: info.size }
      }
    }
  } finally {
    closeSync(fd)
  }
}

/** 原本フォルダ内のPDFまたはフォルダを指定し、取り込めるPDFを照合用の値とともに返す。 */
export function listPdfs(root: string, value: unknown): SourceFile[] {
  if (typeof value !== "string") return fail(LOCATION_ERROR)
  if (root !== resolveFolder(root)) fail(FOLDER_ERROR)
  const target = locationIn(root, value) ?? fail(LOCATION_ERROR)
  const found = target.isFolder
    ? pdfsIn(target.path)
    : [{ path: target.path, size: 0, readable: true }]
  return found.map(({ path, readable }) => {
    const relative = relativeTo(root, path) ?? path
    try {
      if (!readable) fail("PDFファイルの名前を確認してください。")
      if (lstatSync(path).size > MAX_PDF_BYTES) fail("ファイルの上限は25MBです。")
      return { relative, path, digest: fingerprint(readRegularPdf(path)) }
    } catch (error) {
      return { relative, error: error instanceof ValidationError ? error.message : PATH_ERROR }
    }
  })
}

/** 原本フォルダの中にあり、シンボリックリンクを通らない場所だけを受け付ける。 */
function locationIn(root: string, value: string): { path: string; isFolder: boolean } | undefined {
  const given = expanded(value)
  if (given === undefined) return undefined
  const path = given.startsWith("/") ? given : given ? inside(root, given) : root
  const relative = relativeTo(root, path)
  if (relative === undefined || isHidden(relative)) return undefined
  try {
    if (realpathSync.native(path) !== path) return undefined
    const isFolder = statSync(path).isDirectory()
    return isFolder || isPdfName(path) ? { path, isFolder } : undefined
  } catch {
    return undefined
  }
}

function pdfsIn(folder: string): FoundPdf[] {
  let found
  try {
    // 上限を超えたと分かれば、残りは調べない。
    found = [...walkPdfs(folder).take(MAX_LISTED + 1)]
  } catch {
    return fail(LOCATION_ERROR)
  }
  if (found.length > MAX_LISTED) {
    fail(`PDFが${MAX_LISTED}件を超えています。フォルダを絞って指定してください。`)
  }
  if (!found.length) fail("指定したフォルダにPDFがありません。")
  return found.sort((left, right) => comparePaths(left.path, right.path))
}

interface Entry {
  relative: string
  size?: unknown
  digest?: unknown
}

function isEntry(value: unknown): value is Entry {
  return (
    typeof value === "object" &&
    value !== null &&
    "relative" in value &&
    typeof value.relative === "string"
  )
}

/** ブラウザから届いた相対パス・サイズ・SHA-256のすべてが一致する原本を、1件ずつ返す。 */
export function locatePdfs(root: string, entries: unknown): SourceFile[] {
  if (!Array.isArray(entries) || !entries.some(isEntry)) {
    return fail("照合するPDFの一覧を確認し、PDFを選び直してください。")
  }
  if (root !== resolveFolder(root)) fail(FOLDER_ERROR)
  let index: Map<string, FoundPdf[]>
  try {
    index = Map.groupBy(
      walkPdfs(root).filter(({ size, readable }) => readable && size <= MAX_PDF_BYTES),
      ({ path, size }) => `${size}/${basename(path)}`
    )
  } catch {
    return fail(FOLDER_ERROR)
  }

  const digests = new Map<string, string | null>()
  const digestOf = (path: string) => {
    let digest = digests.get(path)
    if (digest === undefined) {
      try {
        const pdf = readRegularPdf(path)
        digest = `${pdf.length}/${fingerprint(pdf)}`
      } catch {
        digest = null
      }
      digests.set(path, digest)
    }
    return digest
  }

  return entries.map((entry: unknown): SourceFile => {
    if (!isEntry(entry)) return { relative: "", error: "PDFのファイル名を確認してください。" }
    const { relative, size, digest } = entry
    const name = basename(relative)
    if (
      relative.split("/").some((part) => !part || part.startsWith(".")) ||
      relative.includes("\\") ||
      relative.includes("\0") ||
      /^.:/su.test(relative) ||
      !isPdfName(name) ||
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      !(size > 0 && size <= MAX_PDF_BYTES) ||
      typeof digest !== "string" ||
      !DIGEST.test(digest)
    ) {
      return { relative, error: "PDFの相対パス・サイズ・照合情報を確認してください。" }
    }
    // ブラウザの相対パスは、選んだフォルダの名前から始まる。2件目が見つかれば残りは読まない。
    const [match, another] = Iterator.from(index.get(`${size}/${name}`) ?? [])
      .map(({ path }) => path)
      .filter((path) => `/${basename(root)}/${relativeTo(root, path)}`.endsWith(`/${relative}`))
      .filter((path) => digestOf(path) === `${size}/${digest}`)
    if (another !== undefined) {
      return { relative, error: "同じPDFが複数あります。フォルダを絞って選び直してください。" }
    }
    if (match !== undefined) return { relative, path: match, digest }
    return {
      relative,
      error: "一致するPDFが見つかりません。元のフォルダとPDFを確認してください。",
    }
  })
}

/** 登録時と同じ内容の原本だけを読み込む。root を渡すと、その配下に限る。 */
export function verifiedPdf(path: unknown, digest: unknown, root?: string | null): Buffer {
  if (typeof path !== "string" || typeof digest !== "string" || !DIGEST.test(digest)) {
    return fail(PATH_ERROR)
  }
  if (!path.startsWith("/") || !isPdfName(path)) fail(PATH_ERROR)
  if (root != null) {
    const relative = relativeTo(root, path)
    if (relative === undefined || isHidden(relative)) fail(PATH_ERROR)
  }
  let pdf
  try {
    if (realpathSync.native(path) !== path) fail(PATH_ERROR)
    pdf = readRegularPdf(path)
  } catch (error) {
    return fail(error instanceof ValidationError ? error.message : PATH_ERROR)
  }
  let actual
  try {
    actual = fingerprint(pdf)
  } catch {
    return fail(CHANGED_ERROR)
  }
  return actual === digest ? pdf : fail(CHANGED_ERROR)
}
