"use client"

import { useState } from "react"
import type { Data, Invoice } from "@invoice/schemas"
import { SparklesIcon } from "lucide-react"

import { Choice } from "@/components/choice"
import { useConfirm } from "@/components/confirm"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/notice"
import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { displayValue, isMatched } from "@/lib/format"
import { titleOf } from "@/lib/schema"
import { cn } from "@/lib/utils"

interface ReadingsDialogProps {
  invoice: Pick<Invoice, "extracted" | "provider" | "schema" | "readings" | "reading_matches">
  /** 比較だけができ、編集欄には反映できない。 */
  readOnly: boolean
  onRead: () => void
  onApply: (name: string) => void
  onClose: () => void
}

interface Line {
  key: string
  title: string
  values: string[]
}

/** 取り込み時の値と各AIの読取値を、スキーマの項目順に1行ずつ並べる。 */
function comparisonLines(schema: Invoice["schema"], sources: Data[]): Line[] {
  return Object.entries(schema.properties).flatMap(([name, spec]) => {
    const columns = Object.entries(spec.items?.properties ?? {})
    const lists = sources.map((source) => source[name])
    if (!columns.length || !lists.every((list) => Array.isArray(list))) {
      const values = sources.map((source) => displayValue(name, source[name]))
      return [{ key: name, title: titleOf(name, spec), values }]
    }
    const count = Math.max(...lists.map((list) => list.length))
    return [
      {
        key: name,
        title: titleOf(name, spec),
        values: lists.map((list) => `${list.length}件`),
      },
      ...Array.from({ length: count }, (_, index) =>
        columns.map(([column, field]) => ({
          key: `${name}.${index}.${column}`,
          title: `${index + 1} · ${titleOf(column, field)}`,
          values: lists.map((list) => displayValue(column, (list[index] as Data | null)?.[column])),
        }))
      ).flat(),
    ]
  })
}

function differs(line: Line): boolean {
  return line.values.some((value) => value !== line.values[0])
}

export function ReadingsDialog({
  invoice,
  readOnly,
  onRead,
  onApply,
  onClose,
}: ReadingsDialogProps) {
  const confirm = useConfirm()
  const { extracted, provider, schema, readings, reading_matches: matches } = invoice
  const names = Object.keys(readings)
  const compared = names.length > 0
  const [chosen, setChosen] = useState(names[0] ?? "")
  const [onlyDifferences, setOnlyDifferences] = useState(false)

  const lines = comparisonLines(schema, [extracted, ...Object.values(readings)])
  const changed = lines.filter(differs)
  const shown = onlyDifferences ? changed : lines
  const head =
    "sticky top-0 z-10 border-b bg-muted px-2.5 py-2.5 text-xs font-semibold whitespace-normal wrap-anywhere"
  const cell =
    "border-b px-2.5 py-2.5 align-top text-[13px] whitespace-pre-line wrap-anywhere max-sm:p-2"

  async function apply() {
    const accepted = await confirm({
      title: `${chosen} の値を編集欄に反映しますか？`,
      description:
        "編集欄をこの読取結果に置き換え、振込額を空欄にします。請求先と口座は照合し直します。保存するまで台帳には反映されません。",
      action: "編集欄に反映",
    })
    if (accepted) onApply(chosen)
  }

  return (
    <Modal
      title={compared ? "AIの読み取り結果" : "取り込み時のデータ"}
      size="full"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" className="max-[480px]:w-full" onClick={onRead}>
            <SparklesIcon data-icon="inline-start" />
            AI追加読み取り
          </Button>
          {compared && !readOnly && (
            <>
              <span className="flex-1 max-sm:hidden" />
              <NativeSelect
                id="reading-provider"
                aria-label="編集欄に反映する読取結果"
                title={chosen}
                className="max-w-[min(260px,100%)] min-w-0 max-sm:flex-1"
                value={chosen}
                onChange={(event) => setChosen(event.target.value)}
              >
                {names.map((name) => (
                  <NativeSelectOption key={name} value={name}>
                    {name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <Button onClick={() => void apply()}>編集欄に反映</Button>
            </>
          )}
        </>
      }
    >
      <Notice>
        {compared
          ? "取り込み時の値と異なる欄を黄色で示します。名義は、それぞれの読取結果の請求先の顧客マスターと照合しています。"
          : "取り込み時点の値を表示しています。編集しても元の値は残ります。"}
      </Notice>
      {compared && (
        <Choice checked={onlyDifferences} onChange={setOnlyDifferences} disabled={!changed.length}>
          差のある項目だけを表示（{changed.length}項目）
        </Choice>
      )}
      <Table
        aria-label="取り込み時の値と読取結果の比較"
        className="table-fixed border-separate border-spacing-0"
        style={{ minWidth: `${9 + (names.length + 1) * 10}rem` }}
        containerProps={{
          role: "region",
          "aria-label": "取り込み時の値と読取結果の比較",
          tabIndex: 0,
          className:
            "min-h-34 overflow-auto rounded-md border outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        }}
      >
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead scope="col" className={cn(head, "left-0 z-20 w-36 border-r max-sm:w-24")}>
              項目
            </TableHead>
            <TableHead scope="col" className={head}>
              {provider}
              {names.includes(provider) && "（取込時）"}
            </TableHead>
            {names.map((name) => (
              <TableHead key={name} scope="col" className={head}>
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {compared && (
            <TableRow>
              <TableHead
                scope="row"
                className={cn(
                  cell,
                  "sticky left-0 h-auto border-r bg-background font-medium text-muted-foreground"
                )}
              >
                名義の照合
              </TableHead>
              <TableCell className={cn(cell, "text-muted-foreground")}>比較元</TableCell>
              {names.map((name) => (
                <TableCell key={name} className={cell}>
                  {matchText(matches[name])}
                </TableCell>
              ))}
            </TableRow>
          )}
          {shown.map((line) => (
            <TableRow key={line.key}>
              <TableHead
                scope="row"
                className={cn(
                  cell,
                  "sticky left-0 h-auto border-r bg-background font-medium text-muted-foreground"
                )}
              >
                {line.title}
              </TableHead>
              {line.values.map((value, index) => {
                const different = value !== line.values[0]
                return (
                  <TableCell
                    key={index}
                    title={different ? "取り込み時の値と異なります" : undefined}
                    className={cn(cell, different && "bg-warning text-warning-foreground")}
                  >
                    {value}
                    {different && <span className="sr-only">（差異あり）</span>}
                  </TableCell>
                )
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Modal>
  )
}

function matchText(match: Invoice["reading_matches"][string] | undefined): string {
  if (!match) return "—"
  if (!isMatched(match.status) || !match.customer) return match.message
  const label = match.status === "matched" ? "一致" : "表記ゆれ"
  return `${label}\n${match.customer.account_holder_kana}`
}
