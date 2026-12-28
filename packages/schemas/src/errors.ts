import { ValidationError } from "@invoice/zengin/errors"

export { ValidationError }

/** 別の画面の変更を上書きしない。 */
export class Conflict extends ValidationError {
  override readonly name: string = "Conflict"
  override readonly status: number = 409
}

/** 指定した番号のデータがない。 */
export class LookupError extends Error {
  override readonly name: string = "LookupError"
  readonly status: number = 404
}
