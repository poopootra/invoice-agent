"use client"

/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）のセルの種類から、1行の入力・文章・選択を
 * 残したもの。編集欄は別枠で開かずセルの中に置き、shadcn/ui の Input・Textarea・NativeSelect を使う。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect"
import type { RowData } from "@tanstack/react-table"
import * as React from "react"

import { DataGridCell } from "@/components/data-grid/data-grid-cell"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"
import type { DataGridCellProps } from "@/lib/data-grid-types"
import { cn } from "@/lib/utils"

// 狭い画面では、入力欄を選んだときにiOSが画面を拡大しない大きさにする。
const EDITOR_TEXT = "text-base/5 md:text-[13px]/5"
const EDITOR =
  "absolute inset-0 h-full min-h-0 rounded-none border-0 px-1.5 py-2 shadow-none focus-visible:ring-0 aria-invalid:ring-0"

export function DataGridDataCell<TData extends RowData>(props: DataGridCellProps<TData>) {
  switch (props.cell.column.columnDef.meta?.variant) {
    case "long-text":
      return <LongTextCell {...props} />
    case "select":
      return <SelectCell {...props} />
    default:
      return <ShortTextCell {...props} />
  }
}

/** 数値や日付など、1行で入力するセル。 */
function ShortTextCell<TData extends RowData>(props: DataGridCellProps<TData>) {
  const { cell, editingCell } = props
  const { meta } = cell.column.columnDef
  const editor = useCellEditor<TData, HTMLInputElement>(props)

  return (
    <DataGridCell {...props} hasControl={editingCell !== null}>
      <CellText {...props} />
      {editingCell && (
        <Input
          {...editor}
          inputMode={meta?.inputMode}
          className={cn(EDITOR, EDITOR_TEXT, meta?.align === "end" && "text-right tabular-nums")}
          onChange={(event) => cell.table.setEditingDraft(event.target.value)}
        />
      )}
    </DataGridCell>
  )
}

/**
 * 文章のセル。日本語の変換は入力欄にフォーカスがないと最初の文字から始まらないため、選んだ時点で
 * 透明な入力欄を重ね、文字を打ち始めたら同じ入力欄のまま編集に移る。
 */
function LongTextCell<TData extends RowData>(props: DataGridCellProps<TData>) {
  const { cell, editingCell, isFocused, readOnly } = props
  const editor = useCellEditor<TData, HTMLTextAreaElement>(props)
  const hasEditor = !readOnly && (isFocused || editingCell !== null)

  return (
    <DataGridCell {...props} hasControl={hasEditor}>
      <CellText {...props} />
      {hasEditor && (
        <Textarea
          {...editor}
          rows={1}
          className={cn(
            EDITOR,
            EDITOR_TEXT,
            "resize-none overflow-hidden wrap-anywhere",
            !editingCell && "opacity-0"
          )}
          onChange={(event) => {
            const draft = event.target.value
            if (editingCell) cell.table.setEditingDraft(draft)
            else cell.startEditing({ draft })
          }}
        />
      )}
    </DataGridCell>
  )
}

/** 決まった値から選ぶセル。選んだ時点で確定する。 */
function SelectCell<TData extends RowData>(props: DataGridCellProps<TData>) {
  const { cell, gridId, isTabStop, readOnly } = props
  const { meta } = cell.column.columnDef

  return (
    <DataGridCell
      {...props}
      hasControl={!readOnly}
      className={cn(props.className, !readOnly && "p-0")}
    >
      {readOnly || !meta ? (
        <CellText {...props} />
      ) : (
        <NativeSelect
          id={`${gridId}-${cell.id}`}
          aria-label={meta.getCellLabel(cell.row.index)}
          tabIndex={isTabStop ? 0 : -1}
          className="w-full [&>select]:rounded-none [&>select]:border-0 [&>select]:pr-4 [&>select]:pl-1.5 [&>select]:text-base [&>select]:shadow-none [&>select]:focus-visible:ring-0 md:[&>select]:text-[13px] [&>svg]:right-0.5 [&>svg]:size-3.5"
          value={meta.formatValue(cell.getValue())}
          onChange={(event) => cell.setValue(meta.parseValue(event.target.value))}
        >
          {meta.options?.map(({ label, value }) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
    </DataGridCell>
  )
}

function useCellEditor<
  TData extends RowData,
  TElement extends HTMLInputElement | HTMLTextAreaElement,
>({ cell, editingCell, gridId }: DataGridCellProps<TData>) {
  const { meta } = cell.column.columnDef
  const draft = editingCell?.draft
  const problem =
    draft !== undefined && meta?.parseValue(draft) === undefined ? (meta?.errorMessage ?? "") : ""
  const ref = React.useRef<TElement>(null)

  // 値にできない文字が残っている間は、フォームの検査で保存やタブの切り替えを止める。
  useIsoLayoutEffect(() => {
    ref.current?.setCustomValidity(problem)
  }, [problem])

  const isInvalid = Boolean(problem && editingCell?.isRejected)
  return {
    ref,
    id: `${gridId}-${cell.id}`,
    "aria-label": meta?.getCellLabel(cell.row.index),
    "aria-invalid": isInvalid || undefined,
    "aria-describedby": isInvalid ? `${gridId}-error` : undefined,
    autoComplete: "off",
    spellCheck: false,
    value: draft ?? meta?.formatValue(cell.getValue()) ?? "",
    // 打ち始めた文字で置き換えられるように選択する。入力を始めた後は、戻ってきても選択し直さない。
    onFocus: (event: React.FocusEvent<TElement>) => {
      if (draft === undefined) event.currentTarget.select()
    },
  }
}

/** セルの値。編集中は確定前の文字を見えない形で置き、文章では文字量に合わせて行の高さを広げる。 */
function CellText<TData extends RowData>({ cell, editingCell }: DataGridCellProps<TData>) {
  const { meta } = cell.column.columnDef
  if (editingCell) {
    const text = editingCell.draft ?? editingCell.initialText
    return (
      <span
        aria-hidden="true"
        className={cn(
          "invisible block",
          meta?.variant === "long-text" ? "wrap-anywhere whitespace-pre-wrap" : "truncate",
          EDITOR_TEXT
        )}
      >
        {/* 末尾の改行も1行として数える。 */}
        {`${text}\u200b`}
      </span>
    )
  }
  const text = meta?.displayValue(cell.getValue())
  return (
    <span
      className={cn("block wrap-anywhere whitespace-pre-wrap", !text && "text-muted-foreground")}
    >
      {text || "—"}
    </span>
  )
}
