"use client"

/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）の行。行の選択と列の仮想化を除き、
 * 行の高さを内容に合わせて測るようにした。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import type { Header, Row, RowData } from "@tanstack/react-table"
import * as React from "react"

import { DataGridDataCell } from "@/components/data-grid/data-grid-cell-variants"
import type { DataGridFeatures } from "@/lib/data-grid-features"
import type { EditingCell } from "@/lib/data-grid-types"
import {
  getCellLayoutStyle,
  getColumnBorderClassName,
  getIsDataColumn,
  getPinnedClassName,
  renderCell,
} from "@/lib/data-grid-utils"
import { cn } from "@/lib/utils"

interface DataGridRowProps<TData extends RowData> {
  row: Row<DataGridFeatures, TData>
  headers: Header<DataGridFeatures, TData, unknown>[]
  rowIndex: number
  start: number
  /** この行にあるセルだけを渡し、ほかの行の描画を省く。 */
  focusedColumnId: string | undefined
  tabStopColumnId: string | undefined
  editingCell: EditingCell | null
  readOnly: boolean
  gridId: string
  measureElement: (element: HTMLDivElement | null) => void
}

export const DataGridRow = React.memo(DataGridRowImpl, (prev, next) => {
  if (prev.row.id !== next.row.id || prev.row.original !== next.row.original) return false
  return (Object.keys(next) as (keyof typeof next)[]).every(
    (key) => key === "row" || Object.is(prev[key], next[key])
  )
}) as typeof DataGridRowImpl

function DataGridRowImpl<TData extends RowData>({
  row,
  headers,
  rowIndex,
  start,
  focusedColumnId,
  tabStopColumnId,
  editingCell,
  readOnly,
  gridId,
  measureElement,
}: DataGridRowProps<TData>) {
  const cells = row.getAllCellsByColumnId()

  return (
    <div
      ref={measureElement}
      role="row"
      aria-rowindex={rowIndex + 2}
      data-index={rowIndex}
      data-slot="data-grid-row"
      className={cn("group/row absolute inset-x-0 flex min-h-10", rowIndex > 0 && "border-t")}
      style={{ top: start }}
    >
      {headers.map(({ column }, columnIndex) => {
        const cell = cells[column.id]
        if (!cell) return null

        const className = cn(
          "min-w-0 outline-none",
          getPinnedClassName(column),
          getColumnBorderClassName(
            column,
            headers[columnIndex - 1]?.column,
            headers[columnIndex + 1]?.column
          )
        )

        if (column.columnDef.enableCellSelection === false) {
          return (
            <div
              key={column.id}
              role="rowheader"
              aria-colindex={columnIndex + 1}
              className={cn(
                "bg-muted px-1 py-2 text-center text-xs/5 font-medium text-muted-foreground group-focus-within/row:bg-success group-focus-within/row:text-primary",
                className
              )}
              style={getCellLayoutStyle(column)}
            >
              {renderCell(cell)}
            </div>
          )
        }

        const cellClassName = cn(
          "bg-background group-focus-within/row:bg-muted focus-within:bg-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-inset",
          className
        )
        const isTabStop = tabStopColumnId === column.id

        if (!getIsDataColumn(column)) {
          return (
            <div
              key={column.id}
              role="gridcell"
              aria-colindex={columnIndex + 1}
              data-slot="data-grid-cell"
              data-utility=""
              data-row-id={row.id}
              data-column-id={column.id}
              tabIndex={isTabStop ? 0 : -1}
              className={cn("flex items-start justify-center p-0.5", cellClassName)}
              style={getCellLayoutStyle(column)}
            >
              {renderCell(cell)}
            </div>
          )
        }

        return (
          <DataGridDataCell
            key={column.id}
            cell={cell}
            columnIndex={columnIndex}
            editingCell={editingCell?.columnId === column.id ? editingCell : null}
            isFocused={focusedColumnId === column.id}
            isTabStop={isTabStop}
            readOnly={readOnly}
            gridId={gridId}
            className={cellClassName}
          />
        )
      })}
    </div>
  )
}
