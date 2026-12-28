"use client"

/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）のフックから、セルの選択・編集・
 * キーボード移動を残したもの。日本語変換中のキー、値にできない入力、画面を離れるときの確定の扱いを加えた。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect"
import { useStableCallback } from "@base-ui/utils/useStableCallback"
import { type ColumnDef, type RowData, type TableOptions, useTable } from "@tanstack/react-table"
import type { Virtualizer } from "@tanstack/react-virtual"
import * as React from "react"

import { type DataGridFeatures, dataGridFeatures } from "@/lib/data-grid-features"
import type { CellPosition, NavigationDirection } from "@/lib/data-grid-types"
import { getCellElement, getCellFocusTarget } from "@/lib/data-grid-utils"

interface UseDataGridProps<TData extends RowData> extends Pick<
  TableOptions<DataGridFeatures, TData>,
  "getRowId" | "readOnly" | "onDataChange" | "initialState"
> {
  data: TData[]
  columns: ColumnDef<DataGridFeatures, TData>[]
}

const EDITOR_SELECTOR = "[data-editing] :is(input, textarea)"

// 画面の移動は、フォームの外のクリック、ブラウザーの戻る・進む、再読み込みから始まる。
const LEAVE_EVENTS = ["click", "popstate", "beforeunload"]

const DIRECTIONS: Record<string, NavigationDirection> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
}

const CTRL_DIRECTIONS: Record<string, NavigationDirection> = {
  ArrowUp: "ctrl+up",
  ArrowDown: "ctrl+down",
  ArrowLeft: "home",
  ArrowRight: "end",
  Home: "ctrl+home",
  End: "ctrl+end",
}

export function useDataGrid<TData extends RowData>({
  data,
  columns,
  getRowId,
  readOnly,
  onDataChange,
  initialState,
}: UseDataGridProps<TData>) {
  const dataGridRef = React.useRef<HTMLDivElement>(null)
  const rowVirtualizerRef = React.useRef<Virtualizer<HTMLDivElement, HTMLDivElement>>(null)
  const pendingFocusRef = React.useRef<CellPosition>(null)
  const pressedCellRef = React.useRef<Element>(null)

  const tableOptions = React.useMemo<TableOptions<DataGridFeatures, TData>>(
    () => ({
      features: dataGridFeatures,
      data,
      columns,
      getRowId,
      readOnly,
      onDataChange,
      initialState,
      // 値を直しても、選んでいるセルを変えない。
      autoResetCellSelection: false,
    }),
    [data, columns, getRowId, readOnly, onDataChange, initialState]
  )
  const table = useTable(tableOptions)
  const { stopEditing } = table
  const isRejected = table.getEditingCell()?.isRejected ?? false
  const wasRejectedRef = React.useRef(false)

  /** 値は変えず、値にできない入力の有無が変わったことだけを親のフォームへ知らせる。 */
  const notifyRejected = useStableCallback(() => onDataChange?.(data))

  // 確定前の入力も、画面を離れるときの破棄の確認に含める。親が移動を扱う前に、確定するか知らせる。
  React.useEffect(() => {
    const onLeave = ({ target }: Event) => {
      const scope = dataGridRef.current?.closest("form") ?? dataGridRef.current
      if (target instanceof Node && scope?.contains(target)) return
      if (!stopEditing()) notifyRejected()
    }
    for (const type of LEAVE_EVENTS) window.addEventListener(type, onLeave, true)
    return () => {
      for (const type of LEAVE_EVENTS) window.removeEventListener(type, onLeave, true)
    }
  }, [stopEditing, notifyRejected])

  // 取り消して元の値に戻ったときも知らせ、親が未保存の判定と照合をやり直せるようにする。
  React.useEffect(() => {
    if (wasRejectedRef.current && !isRejected) notifyRejected()
    wasRejectedRef.current = isRejected
  }, [isRejected, notifyRejected])

  /** セルを画面内へ送り、実際のフォーカスを移す。まだ描画していなければ false を返す。 */
  function revealCell({ rowId, columnId }: CellPosition, shouldScroll = true) {
    const container = dataGridRef.current
    const row = table.getRowModel().rowsById[rowId]
    if (!container || !row) return false

    const cellElement = getCellElement(container, rowId, columnId)
    if (shouldScroll) {
      // 横方向と、表を囲む画面をスクロールする。固定した列はいつも見えているため、横へは送らない。
      const isSticky = cellElement && getComputedStyle(cellElement).position === "sticky"
      const area = isSticky ? cellElement.parentElement : cellElement
      area?.scrollIntoView({ block: "nearest", inline: "nearest" })
      // 行の高さは描画してから測る。測った行で位置がずれても、落ち着くまで縦の位置を合わせ直させる。
      rowVirtualizerRef.current?.scrollToIndex(row.index, { align: "auto" })
    }
    if (!cellElement) return false

    // 編集を終える入力欄はこの後で消えるため、セル自体に移す。
    const target =
      cellElement.dataset.editing === undefined ? getCellFocusTarget(cellElement) : cellElement
    target.focus({ preventScroll: true })
    return true
  }

  function focusCellElement(position: CellPosition, shouldScroll = true) {
    pendingFocusRef.current = null
    if (revealCell(position, shouldScroll)) return
    // 追加した行や離れた行はまだないため、表がフォーカスを預かり、描画した後で移す。
    pendingFocusRef.current = position
    dataGridRef.current?.focus({ preventScroll: true })
  }

  useIsoLayoutEffect(() => {
    const pending = pendingFocusRef.current
    if (!pending) return
    // 描画を待つ間に表の外へ移っていたら、フォーカスを奪わない。
    const hasLeft = document.activeElement !== dataGridRef.current
    if (hasLeft || revealCell(pending)) pendingFocusRef.current = null
  })

  function focusCell(rowId: string, columnId: string) {
    table.setFocusedCell(rowId, columnId)
    focusCellElement({ rowId, columnId })
  }

  /** 編集中の文字を確定する。値にできなければ編集欄へ戻し、false を返す。 */
  function commitEditing() {
    if (stopEditing()) return true
    dataGridRef.current?.querySelector<HTMLElement>(EDITOR_SELECTOR)?.focus()
    return false
  }

  function getEventCell(event: React.SyntheticEvent) {
    const element =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-slot="data-grid-cell"]')
        : null
    const { rowId, columnId } = element?.dataset ?? {}
    if (!element || rowId === undefined || columnId === undefined) return null
    const cell = table.getRowModel().rowsById[rowId]?.getAllCellsByColumnId()[columnId]
    return cell ? { element, cell } : null
  }

  function onEditingKeyDown(event: React.KeyboardEvent<HTMLElement>, editingCell: CellPosition) {
    const { key, shiftKey } = event

    if (key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      table.cancelEditing()
      focusCellElement(editingCell)
      return
    }

    const isNewLine = shiftKey && event.target instanceof HTMLTextAreaElement
    if (key !== "Tab" && (key !== "Enter" || isNewLine)) return

    if (!stopEditing()) {
      event.preventDefault()
      return
    }
    const next =
      key === "Tab"
        ? table.navigate(shiftKey ? "shift+tab" : "tab")
        : table.navigate(shiftKey ? "up" : "down")
    focusCellElement(next ?? editingCell)
    if (next || key === "Enter") event.preventDefault()
  }

  /** 選んだセルの編集を始める。編集に使うキーでなければ false を返す。 */
  function onEditKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    const cell = table.getFocusedCell()
    const variant = cell?.column.columnDef.meta?.variant
    if (!cell || !variant || readOnly) return false

    const { key, ctrlKey, metaKey } = event
    const isCtrlPressed = ctrlKey || metaKey
    const isEditKey = key === "Enter" || key === "F2"

    if (variant === "select") {
      if (!isEditKey) return false
      event.preventDefault()
      if (event.target instanceof HTMLSelectElement) event.target.showPicker?.()
      return true
    }

    if (isEditKey) {
      event.preventDefault()
      cell.startEditing()
      const { target } = event
      if (target instanceof HTMLTextAreaElement) {
        target.setSelectionRange(target.value.length, target.value.length)
      }
      return true
    }

    // 文章のセルは選んだ時点で入力欄があり、文字も貼り付けもブラウザーがそのまま受け取る。
    if (variant === "long-text") return false

    // 開いた入力欄に、ブラウザーがそのまま貼り付ける。
    if (isCtrlPressed) {
      if (key.toLowerCase() === "v") cell.startEditing()
      return false
    }

    if (key === " ") {
      event.preventDefault()
      cell.startEditing()
      return true
    }
    if (key.length === 1 || key === "Delete" || key === "Backspace") {
      event.preventDefault()
      cell.startEditing({ draft: key.length === 1 ? key : "" })
      return true
    }
    return false
  }

  /** 選んだセルの値をコピーする。文字を選択しているときと入力欄では、ブラウザーに任せる。 */
  function copyFocusedCell(event: React.KeyboardEvent<HTMLElement>) {
    const cell = table.getFocusedCell()
    const meta = cell?.column.columnDef.meta
    const selection = document.getSelection()
    const hasSelection =
      selection?.isCollapsed === false && event.currentTarget.contains(selection.anchorNode)
    if (!meta || hasSelection || event.target instanceof HTMLTextAreaElement) return
    event.preventDefault()
    void navigator.clipboard.writeText(meta.displayValue(cell?.getValue()))
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // 日本語の変換を確定・取り消すキーで、表を操作しない。Safariは変換の確定後にEnterを送る。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return

    const editingCell = table.getEditingCell()
    if (editingCell && getEventCell(event)?.element.dataset.editing !== undefined) {
      onEditingKeyDown(event, editingCell)
      return
    }

    const { key, shiftKey, ctrlKey, metaKey, altKey } = event
    const isCtrlPressed = ctrlKey || metaKey
    if (isCtrlPressed && key.toLowerCase() === "c") {
      copyFocusedCell(event)
      return
    }
    if (altKey || onEditKeyDown(event)) return

    const isTab = key === "Tab" && !isCtrlPressed
    const direction = isTab
      ? shiftKey
        ? "shift+tab"
        : "tab"
      : (isCtrlPressed ? CTRL_DIRECTIONS : DIRECTIONS)[key]
    if (!direction) return

    if (!commitEditing()) {
      event.preventDefault()
      return
    }
    const next = table.navigate(direction)
    // 表の端ではブラウザーの移動に任せ、Tabだけで表の外へ出られるようにする。
    if (isTab && !next) return
    event.preventDefault()
    if (next) focusCellElement(next)
  }

  const onMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    pressedCellRef.current = null
    const target = getEventCell(event)
    if (!target || event.button !== 0 || target.element.dataset.editing !== undefined) return

    const { cell, element } = target
    const variant = cell.column.columnDef.meta?.variant
    // 操作のボタンはそのまま押せるようにし、閲覧専用の表では文字を選択できるようにする。
    if (!variant || readOnly) return

    if (!commitEditing()) {
      event.preventDefault()
      return
    }
    if (variant === "select") return
    if (element.contains(document.activeElement)) {
      pressedCellRef.current = element
      return
    }
    event.preventDefault()
    table.setFocusedCell(cell.row.id, cell.column.id)
    focusCellElement({ rowId: cell.row.id, columnId: cell.column.id }, false)
  }

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = getEventCell(event)
    if (target && target.element === pressedCellRef.current) target.cell.startEditing()
  }

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    getEventCell(event)?.cell.startEditing()
  }

  const onFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const target = getEventCell(event)
    if (!target) return
    const { cell, element } = target
    if (!cell.getIsFocused()) table.setFocusedCell(cell.row.id, cell.column.id)
    if (event.target === element && element.dataset.editing === undefined) {
      getCellFocusTarget(element).focus()
    }
  }

  const onBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    // ほかのウィンドウへ切り替えただけなら、フォーカスは入力欄に残るため編集を続ける。
    if (event.target === document.activeElement) return
    if (event.target.matches(EDITOR_SELECTOR)) stopEditing()
  }

  return {
    table,
    dataGridRef,
    rowVirtualizerRef,
    focusCell,
    commitEditing,
    onKeyDown,
    onMouseDown,
    onClick,
    onDoubleClick,
    onFocus,
    onBlur,
  }
}
