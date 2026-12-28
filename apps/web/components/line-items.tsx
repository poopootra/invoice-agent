"use client"

import { useCallback, useId, useMemo, useState } from "react"
import type { Spec } from "@invoice/schemas"
import { useStableCallback } from "@base-ui/utils/useStableCallback"
import type { ColumnDef } from "@tanstack/react-table"
import { PlusIcon, Trash2Icon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { DataGrid } from "@/components/data-grid/data-grid"
import { IconButton } from "@/components/icon-button"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useDataGrid } from "@/hooks/use-data-grid"
import type { DataGridFeatures } from "@/lib/data-grid-features"
import type { DataGridColumnMeta } from "@/lib/data-grid-types"
import { choiceLabel, day, displayValue, parseDay, parseNumber } from "@/lib/format"
import { choicesOf, fieldKind, titleOf, type Row } from "@/lib/schema"

// 独自スキーマの項目名と重ならない列名。
const ROW_NUMBER = "#row"
const SOURCE = "#source"
const ACTIONS = "#actions"

// 横にスクロールしても、行番号・金額・操作を残す。
const INITIAL_STATE = {
  columnPinning: { start: [ROW_NUMBER], end: ["amount", ACTIONS] },
}

// 列の最小の幅。1ページの標準の明細は、幅1280pxの画面を原本と半分ずつに分けても全列が見える。
const COLUMN_SIZES: Record<string, number> = {
  description: 96,
  period: 88,
  quantity: 48,
  unit_price: 60,
  amount: 68,
  tax_included: 72,
  tax_rate: 50,
  page: 50,
  rate: 72,
}

interface LineItemsProps {
  title: string
  fields: [string, Spec][]
  rows: Row[]
  pages: number
  readOnly: boolean
  onChange: (rows: Row[]) => void
  onShowPage: (page: number) => void
}

export function LineItems({
  title,
  fields,
  rows,
  pages,
  readOnly,
  onChange,
  onShowPage,
}: LineItemsProps) {
  const confirm = useConfirm()
  const heading = useId()
  // 行を削除しても、残りの行の編集とフォーカスを取り違えないための番号。
  const [keys, setKeys] = useState(() => rows.map((_, index) => index))
  const [nextKey, setNextKey] = useState(rows.length)
  // AIの結果の反映など、この表の外で行数が変わったときに合わせる。
  if (keys.length !== rows.length) {
    setKeys(rows.map((_, index) => keys[index] ?? nextKey + index))
    setNextKey(nextKey + rows.length)
  }

  // 1ページだけの原本はページ指定が不要。範囲外の読取値は修正できるよう残す。
  const showPage = pages !== 1 || rows.some(({ page }) => page != null && page !== 1)
  const removeRow = useStableCallback(remove)
  const columns = useMemo(() => {
    const shown = fields.filter(([name]) => showPage || name !== "page")
    const hasText = shown.some(([name, spec]) => isText(name, spec))
    const columns: ColumnDef<DataGridFeatures, Row>[] = [
      {
        id: ROW_NUMBER,
        header: "行",
        size: 32,
        enableCellSelection: false,
        cell: ({ row }) => row.index + 1,
      },
      ...shown.map(([name, spec]): ColumnDef<DataGridFeatures, Row> => ({
        id: name,
        accessorFn: (row) => row[name],
        header: titleOf(name, spec),
        size: columnSize(name, spec, rows),
        // 余った幅は主に品目へ、文章のない表では各列へ均等に配る。
        meta: {
          ...columnMeta(title, name, spec),
          grow: name === "description" ? 4 : Number(!hasText || isText(name, spec)),
        },
      })),
    ]
    if (pages > 1 && shown.some(([name]) => name === "page")) {
      columns.push({
        id: SOURCE,
        header: "原本",
        size: 50,
        cell: ({ row }) =>
          isPage(row.original.page, pages) && (
            <Button
              type="button"
              variant="link"
              size="sm"
              tabIndex={-1}
              className="h-9 px-1 text-xs focus-visible:ring-0"
              aria-label={`${title} ${row.index + 1}行目 原本 ${row.original.page}ページを表示`}
              onClick={() => onShowPage(Number(row.original.page))}
            >
              原本へ
            </Button>
          ),
      })
    }
    if (!readOnly) {
      columns.push({
        id: ACTIONS,
        header: "操作",
        size: 40,
        cell: ({ row }) => (
          <IconButton
            label={`${title} ${row.index + 1}行目 削除`}
            tabIndex={-1}
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:ring-0"
            onClick={() => void removeRow(row.index)}
          >
            <Trash2Icon />
          </IconButton>
        ),
      })
    }
    return columns
  }, [title, fields, rows, pages, showPage, readOnly, onShowPage, removeRow])

  const getRowId = useCallback((_: Row, index: number) => String(keys[index]), [keys])
  const { focusCell, commitEditing, ...grid } = useDataGrid({
    data: rows,
    columns,
    getRowId,
    readOnly,
    onDataChange: onChange,
    initialState: INITIAL_STATE,
  })

  function add() {
    const [first] = fields
    if (!first || !commitEditing()) return
    onChange([...rows, Object.fromEntries(fields.map(([name]) => [name, null]))])
    setKeys([...keys, nextKey])
    setNextKey(nextKey + 1)
    focusCell(String(nextKey), first[0])
  }

  async function remove(index: number) {
    const filled = Object.values(rows[index] ?? {}).some((value) => value !== null && value !== "")
    if (
      filled &&
      !(await confirm({
        title: `${title}の${index + 1}行目を削除しますか？`,
        description: "保存するまで台帳には反映されません。",
        action: "削除",
        destructive: true,
      }))
    ) {
      return
    }
    // 行が消える前に、続きを操作できる場所へフォーカスを移す。
    const neighbor = keys[index + 1] ?? keys[index - 1]
    if (neighbor === undefined) document.getElementById(`${heading}-add`)?.focus()
    else focusCell(String(neighbor), ACTIONS)
    onChange(rows.filter((_, position) => position !== index))
    setKeys(keys.filter((_, position) => position !== index))
  }

  return (
    <div className="@container min-w-0">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h3 id={heading} className="text-[15px] font-semibold">
          {title}
        </h3>
        <Badge variant="outline">{rows.length}件</Badge>
        <span className="flex-1" />
        {!readOnly && (
          <Button
            id={`${heading}-add`}
            type="button"
            variant="outline"
            size="sm"
            aria-label={`${title}の行を追加`}
            onClick={add}
          >
            <PlusIcon data-icon="inline-start" />
            行を追加
          </Button>
        )}
      </div>
      <DataGrid {...grid} aria-labelledby={heading} emptyText="記載なし" />
    </div>
  )
}

/** JSON Schemaの1項目を、表の列の入力方法に対応させる。空欄は「記載なし」を表す null にする。 */
function columnMeta(title: string, name: string, spec: Spec): DataGridColumnMeta {
  const label = titleOf(name, spec)
  const kind = fieldKind(name, spec)
  const shared = {
    label,
    getCellLabel: (rowIndex: number) => `${title} ${rowIndex + 1}行目 ${label}`,
    displayValue: (value: unknown) => displayValue(name, value, ""),
    formatValue: (value: unknown) => (value == null ? "" : String(value)),
  }

  if (kind === "choice") {
    const choices = choicesOf(spec)
    return {
      ...shared,
      variant: "select",
      options: [
        { label: "未選択", value: "" },
        ...choices.map((choice) => ({ label: choiceLabel(name, choice), value: String(choice) })),
      ],
      parseValue: (text) => choices.find((choice) => String(choice) === text) ?? null,
    }
  }
  if (kind === "integer" || kind === "number") {
    const integer = kind === "integer"
    return {
      ...shared,
      variant: "text",
      align: "end",
      inputMode: integer ? "numeric" : "decimal",
      parseValue: (text) => {
        const value = parseNumber(text, integer)
        return Number.isNaN(value) ? undefined : value
      },
      errorMessage: `${integer ? "整数" : "数値"}で入力してください。`,
    }
  }
  if (kind === "date") {
    const format = (value: unknown) => day(value == null ? "" : String(value), "")
    return {
      ...shared,
      variant: "text",
      displayValue: format,
      formatValue: format,
      parseValue: (text) => {
        const value = parseDay(text)
        return value === null ? undefined : value || null
      },
      errorMessage: "年/月/日の順で実在する日付を入力してください。",
    }
  }
  if (kind === "json") {
    return {
      ...shared,
      variant: "long-text",
      formatValue: (value) => (value == null ? "" : JSON.stringify(value, null, 2)),
      parseValue: (text) => {
        try {
          return text.trim() ? (JSON.parse(text) as unknown) : null
        } catch {
          return undefined
        }
      },
      errorMessage: "JSONの記述を確認してください。",
    }
  }
  return { ...shared, variant: "long-text", parseValue: (text) => (text.trim() ? text : null) }
}

/** 数値の列は、桁の多い値も折り返さずに読める幅まで広げる。 */
function columnSize(name: string, spec: Spec, rows: Row[]): number {
  const size = COLUMN_SIZES[name] ?? 104
  if (!["integer", "number"].includes(fieldKind(name, spec))) return size
  const longest = Math.max(0, ...rows.map((row) => displayValue(name, row[name], "").length))
  // 数字の幅が広い書体でも、13pxの文字は桁区切りを含めて1文字平均7.5pxに収まる。14pxは余白と罫線。
  return Math.max(size, Math.ceil(longest * 7.5 + 14))
}

function isText(name: string, spec: Spec): boolean {
  return ["text", "json"].includes(fieldKind(name, spec))
}

function isPage(value: unknown, pages: number): boolean {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= pages
}
