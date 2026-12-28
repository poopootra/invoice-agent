/** 入力の不備。文はそのまま画面やコマンドの結果に表示する。 */
export class ValidationError extends Error {
  override readonly name: string = "ValidationError"
  /** HTTPステータス */
  readonly status: number = 400
}
