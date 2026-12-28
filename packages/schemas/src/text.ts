/** 名称の表記の統一。画面とサーバーで同じ結果になるよう、ここだけで定義する。 */

const FULLWIDTH_ASCII = /[\uff01-\uff5e]/g
const HALF_KANA = /[\uff61-\uff9f]+/g

/** 全角の英数字・記号・空白を半角に、半角カナを全角にそろえる。 */
export function normalizedWidth(text: string): string {
  // 丸数字や単位記号まで互換変換すると別の名称が一致してしまう。
  return text
    .replace(FULLWIDTH_ASCII, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replaceAll("　", " ")
    .replace(HALF_KANA, (kana) => kana.normalize("NFKC"))
}

// 濁点と半濁点は、半角では1字に分かれる。
const TO_HALF_KANA = new Map(
  Array.from({ length: 0xff9f - 0xff61 + 1 }, (_, index) => String.fromCharCode(0xff61 + index))
    .flatMap((kana) => [kana, `${kana}ﾞ`, `${kana}ﾟ`])
    .map((half) => [half.normalize("NFKC"), half] as const)
    .filter(([full]) => full.length === 1)
)

/** 名義の字幅だけをそろえる。原本にない空白の削除や読みの変更はしない。 */
export function halfwidthKana(text: string): string {
  return Array.from(normalizedWidth(text), (char) => TO_HALF_KANA.get(char) ?? char).join("")
}

/** 前後の空白を除く。trim() と違い、途中に紛れたBOMは無効な文字として残す。 */
export function strip(text: string): string {
  return /[\S\ufeff](?:.*[\S\ufeff])?/s.exec(text)?.[0] ?? ""
}

/** 制御文字や、見えない書式用の文字を含まない。空白は半角と全角だけを認める。 */
export function isPrintable(text: string): boolean {
  return !/(?![ 　])[\p{C}\p{Z}]/u.test(text)
}

/** 検索のために、全角・半角と大文字・小文字の違いを除く。 */
export function searchable(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
}
