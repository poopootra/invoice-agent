"use client"

/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）の本体から、行の仮想化・列の固定・
 * 見出しを残したもの。検索、右クリックのメニュー、列の並べ替えと幅の変更、行の複数選択は含まない。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import type { RowData } from "@tanstack/react-table"
import {
  defaultRangeExtractor,
  type Range,
  useVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual"
import * as React from "react"

import { DataGridRow } from "@/components/data-grid/data-grid-row"
import { FieldError } from "@/components/ui/field"
import type { useDataGrid } from "@/hooks/use-data-grid"
import {
  getCellLayoutStyle,
  getColumnBorderClassName,
  getNavigableColumns,
  getPinnedClassName,
} from "@/lib/data-grid-utils"
import { cn } from "@/lib/utils"

const ROW_HEIGHT = 40
const MAX_HEIGHT = 480
// 通常の請求書は全行を描画し、ページ内検索と読み上げで行が欠けないようにする。
const OVERSCAN = 30

interface DataGridProps<TData extends RowData>
  extends
    Omit<ReturnType<typeof useDataGrid<TData>>, "focusCell" | "commitEditing">,
    Pick<React.ComponentProps<"div">, "aria-labelledby"> {
  /** 行がないときの表示。 */
  emptyText: string
}

export function DataGrid<TData extends RowData>({
  table,
  dataGridRef,
  rowVirtualizerRef,
  emptyText,
  ...props
}: DataGridProps<TData>) {
  const gridId = React.useId()
  const { rows } = table.getRowModel()
  const headers = table.getLeafHeaders()
  const editingCell = table.getEditingCell()
  const focusedCell = table.getFocusedCell()
  const tabStopRow = focusedCell?.row ?? rows[0]
  const tabStopColumnId = focusedCell?.column.id ?? getNavigableColumns(table)[0]?.id

  const tabStopRowIndex = tabStopRow?.index ?? -1
  const editingRow = editingCell ? table.getRowModel().rowsById[editingCell.rowId] : undefined
  const editingRowIndex = editingRow?.index ?? -1
  // 離れた行までスクロールしても、フォーカスのあるセルと確定前の入力は消さない。
  const rangeExtractor = React.useCallback(
    (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range))
      for (const index of [tabStopRowIndex, editingRowIndex]) {
        if (index !== -1 && index < range.count) indexes.add(index)
      }
      return [...indexes].sort((a, b) => a - b)
    },
    [tabStopRowIndex, editingRowIndex]
  )

  const getItemKey = React.useCallback((index: number) => rows[index]?.id ?? index, [rows])

  // eslint-disable-next-line react-hooks/incompatible-library -- この画面は React Compiler を使わず、結果もメモ化しない。
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => dataGridRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey,
    initialRect: { width: 0, height: MAX_HEIGHT },
    observeElementRect: observeBodyRect,
    overscan: OVERSCAN,
    rangeExtractor,
  })
  React.useImperativeHandle(rowVirtualizerRef, () => rowVirtualizer, [rowVirtualizer])

  const meta = editingCell && table.getColumn(editingCell.columnId)?.columnDef.meta
  const isInvalid =
    editingCell?.isRejected && meta?.parseValue(editingCell.draft ?? "") === undefined

  return (
    <div data-slot="data-grid-wrapper" className="min-w-0">
      <div
        {...props}
        ref={dataGridRef}
        role="grid"
        aria-rowcount={Math.max(rows.length, 1) + 1}
        aria-colcount={headers.length}
        data-slot="data-grid"
        tabIndex={-1}
        className={cn(
          "relative isolate overflow-auto overscroll-x-contain rounded-md border outline-none",
          !table.options.readOnly && "select-none"
        )}
        style={{
          maxHeight: `min(${MAX_HEIGHT}px, 60dvh)`,
          // 固定した見出しと列の下に、選んだセルを隠さない。
          scrollPaddingBlockStart: ROW_HEIGHT + 16,
          scrollPaddingInlineStart: table.getStartTotalSize(),
          scrollPaddingInlineEnd: table.getEndTotalSize(),
        }}
      >
        <div style={{ minWidth: table.getTotalSize() }}>
          <div
            role="rowgroup"
            data-slot="data-grid-header"
            className="sticky top-0 z-30 border-b bg-muted"
          >
            <div role="row" aria-rowindex={1} data-slot="data-grid-header-row" className="flex">
              {headers.map(({ id, column }, columnIndex) => (
                <div
                  key={id}
                  role="columnheader"
                  aria-colindex={columnIndex + 1}
                  data-slot="data-grid-header-cell"
                  className={cn(
                    "flex min-w-0 items-center bg-muted px-1.5 py-2 text-xs font-semibold text-balance wrap-anywhere",
                    column.columnDef.meta?.align === "end" && "justify-end text-right",
                    !column.columnDef.meta && "justify-center px-1 text-center",
                    getPinnedClassName(column),
                    getColumnBorderClassName(
                      column,
                      headers[columnIndex - 1]?.column,
                      headers[columnIndex + 1]?.column
                    )
                  )}
                  style={getCellLayoutStyle(column)}
                >
                  {String(column.columnDef.header)}
                </div>
              ))}
            </div>
          </div>
          {rows.length > 0 ? (
            <div
              role="rowgroup"
              data-slot="data-grid-body"
              className="relative"
              style={{ height: rowVirtualizer.getTotalSize() }}
            >
              {rowVirtualizer.getVirtualItems().map(({ index, start }) => {
                const row = rows[index]
                return (
                  row && (
                    <DataGridRow
                      key={row.id}
                      row={row}
                      headers={headers}
                      rowIndex={index}
                      start={start}
                      focusedColumnId={
                        focusedCell?.row.id === row.id ? focusedCell.column.id : undefined
                      }
                      tabStopColumnId={tabStopRow?.id === row.id ? tabStopColumnId : undefined}
                      editingCell={editingCell?.rowId === row.id ? editingCell : null}
                      readOnly={table.options.readOnly ?? false}
                      gridId={gridId}
                      measureElement={rowVirtualizer.measureElement}
                    />
                  )
                )
              })}
            </div>
          ) : (
            <div role="row" aria-rowindex={2} className="flex">
              <div
                role="gridcell"
                aria-colspan={headers.length}
                className="sticky start-0 grow py-3 text-center text-[13px] text-muted-foreground"
              >
                {emptyText}
              </div>
            </div>
          )}
        </div>
      </div>
      {isInvalid && (
        <FieldError id={`${gridId}-error`} className="mt-1.5 text-xs">
          {`${editingRowIndex + 1}行目 ${meta?.label}：${meta?.errorMessage}`}
        </FieldError>
      )}
    </div>
  )
}

/**
 * 行が見える範囲の大きさを知らせる。固定した見出しの高さを除き、送った行が見出しや下端に隠れないようにする。
 * 高さを測れない環境（jsdom など）では、上限の高さがあるものとして行を描画する。
 */
function observeBodyRect(
  { scrollElement }: Virtualizer<HTMLDivElement, HTMLDivElement>,
  callback: (rect: { width: number; height: number }) => void
) {
  const header = scrollElement?.querySelector<HTMLElement>('[data-slot="data-grid-header"]')
  if (!scrollElement || !header) return

  const measure = () => {
    const height = scrollElement.clientHeight - header.offsetHeight
    callback({ width: scrollElement.clientWidth, height: height || MAX_HEIGHT })
  }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(scrollElement)
  observer.observe(header)
  return () => observer.disconnect()
}
