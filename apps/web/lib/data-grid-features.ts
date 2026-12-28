/*
 * Dice UI Data Grid（https://diceui.com/docs/components/radix/data-grid）の TanStack Table 拡張から、
 * セルの編集・値の更新・キーボード移動だけを残したもの。確定前の文字は状態として持ち、
 * 値にできない文字は確定せずに編集を続ける。
 * Copyright (c) 2024 Sadman Sakib / MIT License（全文は components/data-grid/LICENSE）
 */
import {
  assignPrototypeAPIs,
  assignTableAPIs,
  type Cell,
  cellSelectionFeature,
  columnPinningFeature,
  columnSizingFeature,
  makeStateUpdater,
  metaHelper,
  type OnChangeFn,
  type RowData,
  setStateSlice,
  type Table,
  type TableFeature,
  type TableFeatures,
  tableFeatures,
} from "@tanstack/react-table"

import type {
  CellPosition,
  DataGridColumnMeta,
  EditingCell,
  NavigationDirection,
  StartEditingOptions,
} from "@/lib/data-grid-types"
import { getIsDataColumn, getNavigableColumns, getTabTargetCell } from "@/lib/data-grid-utils"

type DataGridInstance = Table<DataGridFeatures, RowData>
type DataGridCellInstance = Cell<DataGridFeatures, RowData>

interface TableState_DataGridCellEditing {
  editingCell: EditingCell | null
}

interface TableOptions_DataGridCellEditing {
  onEditingCellChange?: OnChangeFn<EditingCell | null>
}

interface Table_DataGridCellEditing {
  getEditingCell: () => EditingCell | null
  setEditingDraft: (draft: string) => void
  /** 編集中の文字を確定して閉じる。値にできなければ編集を続け、false を返す。 */
  stopEditing: () => boolean
  cancelEditing: () => void
}

interface Cell_DataGridCellEditing {
  startEditing: (options?: StartEditingOptions) => void
}

interface TableOptions_DataGridData<TData extends RowData> {
  readOnly?: boolean
  onDataChange?: (data: TData[]) => void
}

interface Cell_DataGridData {
  setValue: (value: unknown) => void
}

interface Table_DataGridNavigation {
  /** 移動先のセルを選ぶ。移動できなければ null を返す。 */
  navigate: (direction: NavigationDirection) => CellPosition | null
}

/* eslint-disable @typescript-eslint/no-unused-vars -- 型の統合では、使わない型引数も元の宣言と同じ名前で並べる必要がある。 */
declare module "@tanstack/react-table" {
  interface Plugins {
    dataGridCellEditingFeature: TableFeature
    dataGridDataFeature: TableFeature
    dataGridNavigationFeature: TableFeature
  }

  interface TableState_FeatureMap {
    dataGridCellEditingFeature: TableState_DataGridCellEditing
  }

  interface TableOptions_FeatureMap<
    in out TFeatures extends TableFeatures,
    in out TData extends RowData,
  > {
    dataGridCellEditingFeature: TableOptions_DataGridCellEditing
    dataGridDataFeature: TableOptions_DataGridData<TData>
  }

  interface Table_FeatureMap<in out TFeatures extends TableFeatures, in out TData extends RowData> {
    dataGridCellEditingFeature: Table_DataGridCellEditing
    dataGridNavigationFeature: Table_DataGridNavigation
  }

  interface Cell_FeatureMap {
    dataGridCellEditingFeature: Cell_DataGridCellEditing
    dataGridDataFeature: Cell_DataGridData
  }
}
/* eslint-enable @typescript-eslint/no-unused-vars */

const dataGridCellEditingFeature: TableFeature = {
  getInitialState: (initialState) => ({
    editingCell: null,
    ...initialState,
  }),
  getDefaultTableOptions: (table) => {
    const options: TableOptions_DataGridCellEditing = {
      onEditingCellChange: makeStateUpdater("editingCell", table),
    }
    return options
  },
  constructTableAPIs: (table) => {
    const instance = asDataGrid(table)

    assignTableAPIs("dataGridCellEditingFeature", table, {
      table_getEditingCell: { fn: () => getEditingCell(instance) },
      table_setEditingDraft: {
        fn: (draft: string) => {
          const editingCell = getEditingCell(instance)
          if (editingCell) setStateSlice(instance, "editingCell", { ...editingCell, draft })
        },
      },
      table_stopEditing: {
        fn: () => {
          if (!commitEditingDraft(instance)) return false
          setStateSlice(instance, "editingCell", null)
          return true
        },
      },
      table_cancelEditing: { fn: () => setStateSlice(instance, "editingCell", null) },
    })
  },
  assignCellPrototype: (prototype, table) => {
    assignPrototypeAPIs("dataGridCellEditingFeature", prototype, table, {
      cell_startEditing: {
        fn: (cell: DataGridCellInstance, options?: StartEditingOptions) => {
          const { table, column } = cell
          const { meta } = column.columnDef
          // 選択肢の列は、値を選んだ時点で確定する。
          if (table.options.readOnly || !meta || meta.variant === "select") return
          if (!cell.getIsFocused() || getIsEditing(cell) || !table.stopEditing()) return

          const editingCell: EditingCell = {
            rowId: cell.row.id,
            columnId: column.id,
            initialText: meta.formatValue(cell.getValue()),
            draft: options?.draft,
          }
          setStateSlice(table, "editingCell", editingCell)
        },
      },
    })
  },
}

/** 行が消えたときや、AIの結果の反映などで値が外から変わったときは、古い編集を続けない。 */
function getEditingCell(table: DataGridInstance) {
  const editingCell = table.atoms.editingCell.get()
  const cell = editingCell && getCell(table, editingCell)
  const text = cell?.column.columnDef.meta?.formatValue(cell.getValue())
  return !table.options.readOnly && text === editingCell?.initialText ? editingCell : null
}

function getIsEditing(cell: DataGridCellInstance) {
  const editingCell = getEditingCell(cell.table)
  return editingCell?.rowId === cell.row.id && editingCell.columnId === cell.column.id
}

function getCell(table: DataGridInstance, { rowId, columnId }: CellPosition) {
  return table.getCoreRowModel().rowsById[rowId]?.getAllCellsByColumnId()[columnId]
}

function commitEditingDraft(table: DataGridInstance) {
  const editingCell = getEditingCell(table)
  if (editingCell?.draft === undefined) return true

  const cell = getCell(table, editingCell)
  const value = cell?.column.columnDef.meta?.parseValue(editingCell.draft)
  if (value === undefined) {
    setStateSlice(table, "editingCell", { ...editingCell, isRejected: true })
    return false
  }
  cell?.setValue(value)
  return true
}

const dataGridDataFeature: TableFeature = {
  assignCellPrototype: (prototype, table) => {
    assignPrototypeAPIs("dataGridDataFeature", prototype, table, {
      cell_setValue: {
        fn: (cell: DataGridCellInstance, value: unknown) => {
          const { data, onDataChange, readOnly } = cell.table.options
          const { meta } = cell.column.columnDef
          // 開いて閉じただけのセルを、変更として扱わない。
          if (readOnly || meta?.formatValue(cell.getValue()) === meta?.formatValue(value)) return
          onDataChange?.(
            data.map((row, index) =>
              index === cell.row.index ? { ...(row as object), [cell.column.id]: value } : row
            )
          )
        },
      },
    })
  },
}

const PAGE_SIZE = 10

const dataGridNavigationFeature: TableFeature = {
  constructTableAPIs: (table) => {
    const instance = asDataGrid(table)

    assignTableAPIs("dataGridNavigationFeature", table, {
      table_navigate: {
        fn: (direction: NavigationDirection) => {
          const focusedCell = instance.getFocusedCell()
          if (!focusedCell) return null
          const target = getNavigationTarget(
            instance,
            { rowId: focusedCell.row.id, columnId: focusedCell.column.id },
            direction
          )
          if (target) instance.setFocusedCell(target.rowId, target.columnId)
          return target
        },
      },
    })
  },
}

function getNavigationTarget(
  table: DataGridInstance,
  from: CellPosition,
  direction: NavigationDirection
): CellPosition | null {
  const { rows, rowsById } = table.getRowModel()
  const rowIndex = rowsById[from.rowId]?.index ?? -1
  if (rowIndex === -1) return null

  const columns = getNavigableColumns(table)
  const columnIds = columns.map((column) => column.id)
  const dataColumnIds = columns.filter(getIsDataColumn).map((column) => column.id)
  const firstDataColumnId = dataColumnIds[0] ?? from.columnId
  const lastDataColumnId = dataColumnIds.at(-1) ?? from.columnId
  const lastRowIndex = rows.length - 1

  let nextRowIndex = rowIndex
  let nextColumnId = from.columnId

  switch (direction) {
    case "up":
      nextRowIndex = Math.max(0, rowIndex - 1)
      break
    case "down":
      nextRowIndex = Math.min(lastRowIndex, rowIndex + 1)
      break
    case "left":
    case "right": {
      const step = direction === "right" ? 1 : -1
      nextColumnId = columnIds[columnIds.indexOf(from.columnId) + step] ?? from.columnId
      break
    }
    case "home":
      nextColumnId = firstDataColumnId
      break
    case "end":
      nextColumnId = lastDataColumnId
      break
    case "ctrl+home":
      nextRowIndex = 0
      nextColumnId = firstDataColumnId
      break
    case "ctrl+end":
      nextRowIndex = lastRowIndex
      nextColumnId = lastDataColumnId
      break
    case "ctrl+up":
      nextRowIndex = 0
      break
    case "ctrl+down":
      nextRowIndex = lastRowIndex
      break
    case "pageup":
      nextRowIndex = Math.max(0, rowIndex - PAGE_SIZE)
      break
    case "pagedown":
      nextRowIndex = Math.min(lastRowIndex, rowIndex + PAGE_SIZE)
      break
    case "tab":
    case "shift+tab": {
      const target = getTabTargetCell({
        rowIndex,
        columnId: from.columnId,
        columnIds,
        rowCount: rows.length,
        isBackward: direction === "shift+tab",
        getIsColumnTabbable: (columnId) => dataColumnIds.includes(columnId),
      })
      if (!target) return null
      nextRowIndex = target.rowIndex
      nextColumnId = target.columnId
      break
    }
  }

  const nextRow = rows[nextRowIndex]
  if (!nextRow || (nextRow.id === from.rowId && nextColumnId === from.columnId)) return null

  return { rowId: nextRow.id, columnId: nextColumnId }
}

function asDataGrid(table: object) {
  return table as DataGridInstance
}

export const dataGridFeatures = tableFeatures({
  cellSelectionFeature,
  columnPinningFeature,
  columnSizingFeature,
  dataGridCellEditingFeature,
  dataGridDataFeature,
  dataGridNavigationFeature,
  columnMeta: metaHelper<DataGridColumnMeta>(),
})

export type DataGridFeatures = typeof dataGridFeatures
