/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）の型を、明細と税の編集に使う範囲へ絞ったもの。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import type { Cell, RowData } from "@tanstack/react-table"

import type { DataGridFeatures } from "@/lib/data-grid-features"

export type NavigationDirection =
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "ctrl+up"
  | "ctrl+down"
  | "ctrl+home"
  | "ctrl+end"
  | "pageup"
  | "pagedown"
  | "tab"
  | "shift+tab"

interface ColumnSelectOption {
  label: string
  value: string
}

/** 値を編集する列の設定。行番号や操作の列には付けない。 */
export interface DataGridColumnMeta {
  label: string
  variant: "text" | "long-text" | "select"
  options?: ColumnSelectOption[]
  align?: "end"
  /** 表の幅が余ったときに広げる割合。 */
  grow?: number
  inputMode?: "numeric" | "decimal"
  /** 行番号を含む、読み上げ用の名前。 */
  getCellLabel: (rowIndex: number) => string
  /** 画面に出す文字。値がなければ空文字を返す。 */
  displayValue: (value: unknown) => string
  /** 編集欄に入れる文字。 */
  formatValue: (value: unknown) => string
  /** 入力した文字を値に戻す。値にできない文字には undefined を返す。 */
  parseValue: (text: string) => unknown
  /** 値にできない文字を確定しようとしたときの説明。 */
  errorMessage?: string
}

export interface CellPosition {
  rowId: string
  columnId: string
}

export interface EditingCell extends CellPosition {
  /** 編集を始めたときの文字。 */
  initialText: string
  /** 確定前の文字。まだ入力していなければ undefined。 */
  draft?: string
  /** 値にできない文字を確定しようとした。 */
  isRejected?: boolean
}

export interface StartEditingOptions {
  draft?: string
}

export interface DataGridCellProps<TData extends RowData> {
  cell: Cell<DataGridFeatures, TData>
  columnIndex: number
  /** このセルを編集しているときだけ渡す。 */
  editingCell: EditingCell | null
  isFocused: boolean
  /** Tabキーで表に入ったときの行き先。表の中で1つだけにする。 */
  isTabStop: boolean
  readOnly: boolean
  /** 表ごとに異なる文字。入力欄と誤りの説明のidに付け、フォームのほかの項目と重ねない。 */
  gridId: string
  className: string
}
