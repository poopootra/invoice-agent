"use client"

/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）のセル。選択範囲・検索・共同編集の表示を除き、
 * 行番号を含む読み上げ名を加えた。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect"
import type { RowData } from "@tanstack/react-table"
import * as React from "react"

import type { DataGridCellProps } from "@/lib/data-grid-types"
import { getCellFocusTarget, getCellLayoutStyle } from "@/lib/data-grid-utils"
import { cn } from "@/lib/utils"

interface DataGridCellElementProps<TData extends RowData> extends DataGridCellProps<TData> {
  /** セルの中の入力欄がフォーカスを受け取る。 */
  hasControl: boolean
  children: React.ReactNode
}

export function DataGridCell<TData extends RowData>({
  cell,
  columnIndex,
  editingCell,
  isFocused,
  isTabStop,
  readOnly,
  hasControl,
  className,
  children,
}: DataGridCellElementProps<TData>) {
  const cellRef = React.useRef<HTMLDivElement>(null)
  const isEditing = editingCell !== null
  const { meta } = cell.column.columnDef

  // 選んだセルに入力欄が現れたときは、セルからフォーカスを引き継ぐ。
  useIsoLayoutEffect(() => {
    const element = cellRef.current
    if (!isFocused || !element?.contains(document.activeElement)) return
    getCellFocusTarget(element).focus({ preventScroll: true })
  }, [isFocused, isEditing])

  return (
    <div
      ref={cellRef}
      role="gridcell"
      aria-colindex={columnIndex + 1}
      aria-label={`${meta?.getCellLabel(cell.row.index)} ${meta?.displayValue(cell.getValue()) || "未入力"}`}
      aria-readonly={readOnly || undefined}
      data-slot="data-grid-cell"
      data-row-id={cell.row.id}
      data-column-id={cell.column.id}
      data-editing={isEditing ? "" : undefined}
      tabIndex={isTabStop && !hasControl ? 0 : -1}
      className={cn(
        "px-1.5 py-2 text-[13px]/5",
        meta?.align === "end" && "text-right tabular-nums",
        className,
        editingCell?.isRejected &&
          "ring-2 ring-destructive ring-inset focus-within:ring-destructive"
      )}
      style={getCellLayoutStyle(cell.column)}
    >
      {children}
    </div>
  )
}
