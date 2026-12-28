/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）の補助関数から、使うものだけを残したもの。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import type { Cell, Column, RowData, Table } from "@tanstack/react-table"
import type * as React from "react"

import type { DataGridFeatures } from "@/lib/data-grid-features"

/** 値を編集する列。行番号・原本・操作の列は含まない。 */
export function getIsDataColumn<TData extends RowData>(column: Column<DataGridFeatures, TData>) {
  return column.columnDef.meta !== undefined
}

/** フォーカスを移せる列を、固定した列も含めて画面の並び順で返す。 */
export function getNavigableColumns<TData extends RowData>(table: Table<DataGridFeatures, TData>) {
  return table
    .getLeafHeaders()
    .map((header) => header.column)
    .filter((column) => column.columnDef.enableCellSelection !== false)
}

export function getColumnBorderClassName<TData extends RowData>(
  column: Column<DataGridFeatures, TData>,
  previousColumn: Column<DataGridFeatures, TData> | undefined,
  nextColumn: Column<DataGridFeatures, TData> | undefined
) {
  const isEnd = column.getIsPinned() === "end"
  const isFirstEnd = isEnd && previousColumn?.getIsPinned() !== "end"
  const isBeforeEnd = !isEnd && nextColumn?.getIsPinned() === "end"
  return { "border-s": isFirstEnd, "border-e": nextColumn !== undefined && !isBeforeEnd }
}

/** 狭いときは右端の固定を外し、ほかの列を読める幅を残す。位置の指定は getCellLayoutStyle が付ける。 */
export function getPinnedClassName<TData extends RowData>(column: Column<DataGridFeatures, TData>) {
  const pinned = column.getIsPinned()
  if (pinned === "start") return "sticky z-20"
  if (pinned === "end") return "sticky z-20 @max-[420px]:relative @max-[420px]:end-auto!"
  return "relative"
}

export function getCellLayoutStyle<TData extends RowData>(
  column: Column<DataGridFeatures, TData>
): React.CSSProperties {
  const pinned = column.getIsPinned()
  const size = column.getSize()
  return {
    flex: `${column.columnDef.meta?.grow ?? 0} 0 ${size}px`,
    insetInlineStart: pinned === "start" ? column.getStart("start") : undefined,
    insetInlineEnd: pinned === "end" ? column.getAfter("end") : undefined,
  }
}

export function getTabTargetCell({
  rowIndex,
  columnId,
  columnIds,
  rowCount,
  isBackward,
  getIsColumnTabbable,
}: {
  rowIndex: number
  columnId: string
  columnIds: string[]
  rowCount: number
  isBackward: boolean
  getIsColumnTabbable: (columnId: string) => boolean
}): { rowIndex: number; columnId: string } | null {
  const colIndex = columnIds.indexOf(columnId)
  if (colIndex === -1 || !columnIds.some(getIsColumnTabbable)) return null

  const step = isBackward ? -1 : 1
  let nextRowIndex = rowIndex
  let nextColIndex = colIndex

  while (true) {
    nextColIndex += step
    if (nextColIndex >= columnIds.length) {
      nextColIndex = 0
      nextRowIndex++
    } else if (nextColIndex < 0) {
      nextColIndex = columnIds.length - 1
      nextRowIndex--
    }

    if (nextRowIndex < 0 || nextRowIndex >= rowCount) return null

    const nextColumnId = columnIds[nextColIndex]
    if (nextColumnId && getIsColumnTabbable(nextColumnId)) {
      return { rowIndex: nextRowIndex, columnId: nextColumnId }
    }
  }
}

function escapeAttributeValue(value: string) {
  return value.replace(/["\\]/g, "\\$&")
}

export function getCellElement(container: HTMLElement, rowId: string, columnId: string) {
  return container.querySelector<HTMLElement>(
    `[data-slot="data-grid-cell"][data-row-id="${escapeAttributeValue(rowId)}"][data-column-id="${escapeAttributeValue(columnId)}"]`
  )
}

/** 入力欄やボタンのあるセルではその部品へ、ほかはセル自体へフォーカスを移す。 */
export function getCellFocusTarget(cellElement: HTMLElement) {
  return cellElement.querySelector<HTMLElement>("input, textarea, select, button") ?? cellElement
}

/** 列の表示関数を直接呼ぶ。部品にすると、列を作り直したときに押している途中のボタンが置き換わる。 */
export function renderCell<TData extends RowData>(
  cell: Cell<DataGridFeatures, TData>
): React.ReactNode {
  const template = cell.column.columnDef.cell
  return typeof template === "function" ? template(cell.getContext()) : template
}
