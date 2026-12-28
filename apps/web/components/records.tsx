import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cn } from "@/lib/utils"

interface Column {
  title: string
  /** 金額の列。右に揃え、折り返さない。 */
  amount?: boolean
}

interface RecordsProps {
  label: string
  columns: Column[]
  rows: { key: React.Key; cells: React.ReactNode[] }[]
}

/** 確認用の表。幅が狭い画面では、1件ごとに項目名と値を縦に並べる。 */
export function Records({ label, columns, rows }: RecordsProps) {
  return (
    <Table
      aria-label={label}
      className="text-[13px] max-sm:block"
      containerProps={{ className: "shrink-0" }}
    >
      <TableHeader className="max-sm:sr-only">
        <TableRow className="hover:bg-transparent">
          {columns.map((column) => (
            <TableHead
              key={column.title}
              scope="col"
              className={cn("bg-muted text-xs font-semibold", column.amount && "text-right")}
            >
              {column.title}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody className="max-sm:block max-sm:border-t">
        {rows.map((row) => (
          <TableRow
            key={row.key}
            className="hover:bg-transparent max-sm:block max-sm:border-b! max-sm:py-2"
          >
            {row.cells.map((cell, index) => {
              const column = columns[index]
              return (
                <TableCell
                  key={column?.title ?? index}
                  data-label={column?.title}
                  className={cn(
                    "py-2.5 align-top leading-relaxed wrap-anywhere whitespace-pre-line",
                    "max-sm:grid max-sm:grid-cols-[minmax(80px,32%)_minmax(0,1fr)] max-sm:items-baseline max-sm:gap-3 max-sm:px-0 max-sm:py-1 max-sm:text-right",
                    "max-sm:before:text-left max-sm:before:text-xs max-sm:before:text-muted-foreground max-sm:before:content-[attr(data-label)_/_'']",
                    column?.amount &&
                      "text-right font-semibold whitespace-nowrap max-sm:text-[15px] max-sm:text-primary"
                  )}
                >
                  {cell ?? "—"}
                </TableCell>
              )
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** 項目名と値の2列だけの確認表。 */
export function Details({ label, items }: { label: string; items: [string, React.ReactNode][] }) {
  return (
    <Table aria-label={label} className="text-[13px]" containerProps={{ className: "shrink-0" }}>
      <TableBody>
        {items.map(([title, value]) => (
          <TableRow key={title} className="hover:bg-transparent">
            <TableHead
              scope="row"
              className="h-auto w-[32%] py-2.5 align-top font-normal whitespace-normal text-muted-foreground"
            >
              {title}
            </TableHead>
            <TableCell className="py-2.5 font-medium wrap-anywhere whitespace-pre-line">
              {value}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
