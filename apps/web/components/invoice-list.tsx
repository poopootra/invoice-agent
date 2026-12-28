"use client"

import { useEffect, useRef } from "react"
import type { Client, Status, Summary } from "@invoice/schemas"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CircleAlertIcon,
  DownloadIcon,
  FileTextIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  UploadIcon,
} from "lucide-react"

import { MenuTrigger } from "@/components/desk-sidebar"
import { IconButton } from "@/components/icon-button"
import { StatusMenu } from "@/components/status-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { day, isMatched, STATUS_LABELS, yen } from "@/lib/format"
import {
  DEFAULT_VIEW,
  exportCheck,
  groupRows,
  nextSort,
  rowNames,
  searchRows,
  selectedRows,
  sumOf,
  visibleRows,
  type ClientGroup,
  type ListView,
  type Selection,
  type SortKey,
} from "@/lib/list"
import { cn } from "@/lib/utils"

interface InvoiceListProps {
  rows: Summary[] | null
  clients: Client[]
  refreshing: boolean
  failed: boolean
  view: ListView
  onView: (view: ListView) => void
  selection: Selection
  onSelection: (selection: Selection) => void
  /** 詳細から戻ったときに、見ていた行へ操作位置を戻す。 */
  returnTo: number | null
  onOpen: (id: number) => void
  onStatus: (row: Summary, status: Status) => void
  onRefresh: () => void
  onImport: () => void
  onRead: () => void
  onExport: () => void
  /** 請求先の設定を開く。会社が決まっていれば、その会社から始める。 */
  onSettings: (clientId: number | null) => void
}

const FILTERS = [["all", "すべて"], ...Object.entries(STATUS_LABELS)] as [
  ListView["status"],
  string,
][]

// 表が狭ければ、詳細で確認できる列から順に省く。メニューの開閉でも幅が変わるため、画面ではなく一覧の幅に合わせる。
const WIDE_ONLY = {
  number: "@max-[1001px]:hidden",
  issued: "@max-[1201px]:hidden",
  due: "@max-[681px]:hidden",
  amount: "@max-[526px]:hidden",
  match: "@max-[850px]:hidden",
  open: "@max-[781px]:hidden",
}

// 狭い表では状態が右端の列になる。
const STATUS_CELL = "text-center @max-[781px]:pr-3 max-xs:pr-2"
const CHECK_CELL = "w-12 pr-1! pl-(--panel) max-md:w-8 max-md:pl-3 max-xs:pl-2.5 max-2xs:pl-1.5"

export function InvoiceList({
  rows,
  clients,
  refreshing,
  failed,
  view,
  onView,
  selection,
  onSelection,
  returnTo,
  onOpen,
  onStatus,
  onRefresh,
  onImport,
  onRead,
  onExport,
  onSettings,
}: InvoiceListProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const frame = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (returnTo === null) return
    const link = document.getElementById(`invoice-${returnTo}`) ?? heading.current
    link?.focus({ preventScroll: true })
    link?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [returnTo])

  // 状態を変えて絞り込みから外れた行と一緒に、キーボードの操作位置を失わない。
  const previous = useRef(rows)
  useEffect(() => {
    if (previous.current && document.activeElement === document.body) {
      heading.current?.focus({ preventScroll: true })
    }
    previous.current = rows
  }, [rows])

  const all = rows ?? []
  const names = rowNames(all)
  const found = searchRows(all, view)
  const shown = visibleRows(all, view)
  const chosen = selectedRows(all, selection)
  const chosenIds = new Set(chosen.map((row) => row.id))
  const hidden = chosen.length - shown.filter((row) => chosenIds.has(row.id)).length
  const priced = shown.filter((row) => row.total !== null)
  const { payer, problem, unset } = exportCheck(chosen, clients)
  const repeated = chosen.filter((row) => row.batch_id !== null).length
  const count = (id: number | null) => all.filter((row) => row.client_id === id).length

  function select(targets: Summary[], checked: boolean) {
    const next = new Map(chosen.map((row) => [row.id, row.revision]))
    for (const row of targets) {
      if (checked) next.set(row.id, row.revision)
      else next.delete(row.id)
    }
    onSelection(next)
  }

  /** 対象の行がすべて選ばれていれば true、一部だけなら "indeterminate"。 */
  function checkedOf(targets: Summary[]) {
    const checked = targets.filter((row) => chosenIds.has(row.id)).length
    return checked > 0 && (checked === targets.length || "indeterminate")
  }

  function sort(key: SortKey) {
    onView({ ...view, sort: nextSort(view.sort, key) })
    frame.current?.scrollTo?.(0, 0)
  }

  const header = { sort: view.sort, onSort: sort }

  return (
    <div className="@container h-full stacked:h-auto">
      <div className="mx-auto flex h-full w-full max-w-[1512px] flex-col px-(--gutter) pt-6 pb-6 max-md:pt-4 stacked:h-auto">
        <header className="mb-5 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 max-md:mb-4 max-md:gap-x-2">
          <MenuTrigger />
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-2xl leading-snug font-semibold whitespace-nowrap outline-none max-md:text-[21px] max-xs:text-xl max-2xs:text-lg"
          >
            請求書一覧
          </h1>
          <span
            role="status"
            className="text-[13px] font-medium whitespace-nowrap text-muted-foreground max-sm:text-xs"
          >
            {rows &&
              (shown.length === rows.length ? "全" : `${shown.length} / `) + `${rows.length}件`}
          </span>
          <span className="flex-1" />
          {shown.length > 0 && (
            <p className="flex items-baseline gap-3 text-[13px] text-muted-foreground max-md:text-xs max-sm:order-last max-sm:basis-full max-sm:justify-between">
              <span>
                {priced.length === shown.length
                  ? "請求合計"
                  : `入力済み ${priced.length}件の請求合計`}
              </span>
              <strong className="text-2xl leading-tight font-semibold tracking-tight text-foreground max-md:text-[21px] max-sm:text-[19px]">
                {priced.length ? yen(sumOf(priced, "total")) : "—"}
              </strong>
            </p>
          )}
          {rows?.length !== 0 && (
            <Button
              aria-label="PDFを取り込む"
              disabled={!rows}
              className="ml-2 max-md:ml-0"
              onClick={onImport}
            >
              <UploadIcon data-icon="inline-start" className="max-xs:hidden" />
              <span>
                <span className="max-2xs:hidden">PDFを</span>取り込む
              </span>
            </Button>
          )}
        </header>

        <Card size="sm" className="min-h-0 gap-0 py-0">
          {rows?.length !== 0 && (
            <CardHeader className="flex shrink-0 flex-wrap items-center gap-2 py-3 max-md:px-3">
              <ToggleGroup
                type="single"
                spacing={0}
                variant="outline"
                aria-label="状態で絞り込む"
                value={view.status}
                // 選択中のものを押しても絞り込みは解除しない。
                onValueChange={(status) =>
                  status && onView({ ...view, status: status as ListView["status"] })
                }
                className="@max-[1001px]:order-last @max-[1001px]:w-full"
              >
                {FILTERS.map(([status, label]) => (
                  <ToggleGroupItem
                    key={status}
                    value={status}
                    className="gap-1.5 max-sm:h-12 max-sm:min-w-0 max-sm:flex-col max-sm:gap-0.5 max-sm:px-0.5! max-sm:text-xs max-2xs:text-[11px] @max-[1001px]:flex-1"
                  >
                    {label}{" "}
                    <Badge
                      variant={view.status === status ? "default" : "outline"}
                      className="min-w-5 px-1"
                    >
                      {status === "all"
                        ? found.length
                        : found.filter((row) => row.status === status).length}
                    </Badge>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <span className="flex-1 @max-[1001px]:hidden" />
              <NativeSelect
                name="client_filter"
                aria-label="請求先で絞り込む"
                className="w-52 min-w-0 @max-[1001px]:w-auto @max-[1001px]:flex-1"
                value={String(view.client)}
                onChange={({ target: { value } }) =>
                  onView({
                    ...view,
                    client: value === "all" ? value : value === "null" ? null : Number(value),
                  })
                }
              >
                <NativeSelectOption value="all">すべての請求先</NativeSelectOption>
                {(count(null) > 0 || view.client === null) && (
                  <NativeSelectOption value="null">未分類（{count(null)}件）</NativeSelectOption>
                )}
                {clients.map(({ id, name }) => (
                  <NativeSelectOption key={id} value={id}>
                    {name}（{count(id)}件）
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <InputGroup className="w-[min(18vw,240px)] @max-[1001px]:w-auto @max-[1001px]:flex-1">
                <InputGroupAddon>
                  <SearchIcon aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  ref={search}
                  id="invoice-search"
                  type="search"
                  aria-label="請求書を検索"
                  placeholder="検索"
                  title="請求元・請求先・請求番号・ファイル名"
                  value={view.query}
                  onChange={(event) => onView({ ...view, query: event.target.value })}
                />
              </InputGroup>
              <IconButton label="一覧を更新" disabled={refreshing} onClick={onRefresh}>
                <RefreshCwIcon className={cn(refreshing && "animate-spin")} />
              </IconButton>
            </CardHeader>
          )}
          <CardContent className="min-h-0 px-0">
            {rows === null ? (
              <Placeholder failed={failed} />
            ) : rows.length === 0 ? (
              <Empty className="py-16 max-sm:px-4">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <FileTextIcon />
                  </EmptyMedia>
                  <EmptyTitle className="font-semibold">請求書がありません</EmptyTitle>
                  <EmptyDescription>PDFやフォルダをここにドロップできます。</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button size="lg" className="px-4" onClick={onImport}>
                    <UploadIcon data-icon="inline-start" />
                    PDFを取り込む
                  </Button>
                </EmptyContent>
              </Empty>
            ) : shown.length === 0 ? (
              <Empty className="py-14 max-sm:px-4">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchIcon />
                  </EmptyMedia>
                  <EmptyTitle className="text-base font-semibold">
                    条件に合う請求書がありません
                  </EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    variant="outline"
                    onClick={() => {
                      onView({ ...DEFAULT_VIEW, sort: view.sort })
                      search.current?.focus()
                    }}
                  >
                    検索と絞り込みを解除
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <Table
                aria-label="請求書一覧"
                className="border-separate border-spacing-0"
                containerProps={{
                  ref: frame,
                  role: "region",
                  "aria-label": "請求書テーブル",
                  tabIndex: 0,
                  className:
                    "min-h-0 scroll-pt-24 overflow-auto outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset stacked:max-h-[max(58dvh,240px)]",
                }}
              >
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <Heading className={CHECK_CELL}>
                      <Checkbox
                        aria-label="表示中の請求書をすべて選択"
                        title="表示中の請求書をすべて選択"
                        checked={checkedOf(shown)}
                        onCheckedChange={(value) => select(shown, value === true)}
                      />
                    </Heading>
                    <SortHeading name="issuer" {...header}>
                      請求元<span className="@max-[1001px]:hidden">・ファイル名</span>
                    </SortHeading>
                    <Heading className={WIDE_ONLY.number}>請求番号</Heading>
                    <SortHeading name="issued_on" className={WIDE_ONLY.issued} {...header}>
                      発行日
                    </SortHeading>
                    <SortHeading name="due_on" className={WIDE_ONLY.due} {...header}>
                      支払期限
                    </SortHeading>
                    <SortHeading name="total" amount {...header}>
                      請求額
                    </SortHeading>
                    <SortHeading name="amount" amount className={WIDE_ONLY.amount} {...header}>
                      振込額
                    </SortHeading>
                    <Heading className={WIDE_ONLY.match}>口座照合</Heading>
                    <Heading className={STATUS_CELL}>状態</Heading>
                    <Heading className={cn("w-9 pr-5 pl-0", WIDE_ONLY.open)}>
                      <span className="sr-only">詳細</span>
                    </Heading>
                  </TableRow>
                </TableHeader>
                {groupRows(shown).map((group) => (
                  <TableBody key={group.id}>
                    <GroupHeading
                      group={group}
                      registered={clients.length > 0}
                      checked={checkedOf(group.rows)}
                      onSelect={(checked) => select(group.rows, checked)}
                      onSettings={() => onSettings(null)}
                    />
                    {group.rows.map((row) => (
                      <InvoiceRow
                        key={row.id}
                        row={row}
                        {...names.get(row.id)}
                        selected={chosenIds.has(row.id)}
                        onSelect={(checked) => select([row], checked)}
                        onStatus={(status) => onStatus(row, status)}
                        onOpen={() => onOpen(row.id)}
                      />
                    ))}
                  </TableBody>
                ))}
              </Table>
            )}
          </CardContent>
          {all.length > 0 && (shown.length > 0 || chosen.length > 0) && (
            <>
              <Separator />
              <CardFooter className="shrink-0 flex-wrap gap-x-4 gap-y-2 py-3 max-md:px-3">
                <div className="flex items-center gap-1 max-sm:w-full max-sm:justify-between">
                  <p role="status" className="text-sm text-muted-foreground max-sm:text-xs">
                    {chosen.length
                      ? `${chosen.length}件を選択中${hidden ? `（うち表示外${hidden}件）` : ""}`
                      : problem}
                  </p>
                  {chosen.length > 0 && (
                    <Button
                      variant="link"
                      size="sm"
                      className="px-1"
                      onClick={() => {
                        onSelection(new Map())
                        search.current?.focus()
                      }}
                    >
                      選択を解除
                    </Button>
                  )}
                </div>
                <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2 max-sm:w-full max-sm:justify-between">
                  {payer ? (
                    <p className="flex flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground max-sm:text-xs">
                      {repeated > 0 && (
                        <span className="font-medium text-warning-foreground">
                          再出力 {repeated}件を含む
                        </span>
                      )}
                      <span>
                        振込合計{" "}
                        <strong className="ml-1 text-xl font-semibold text-foreground max-md:text-base">
                          {yen(sumOf(chosen, "amount"))}
                        </strong>
                      </span>
                    </p>
                  ) : (
                    chosen.length > 0 && (
                      <p
                        id="export-problem"
                        aria-live="polite"
                        className="text-[13px] leading-snug text-warning-foreground max-sm:text-xs"
                      >
                        {problem}
                        {unset && (
                          <Button
                            variant="link"
                            size="sm"
                            className="h-auto px-1 py-0"
                            onClick={() => onSettings(unset.id)}
                          >
                            設定を開く
                          </Button>
                        )}
                      </p>
                    )
                  )}
                  <div className="flex gap-2 max-sm:w-full max-sm:*:flex-1">
                    <Button variant="outline" disabled={!chosen.length} onClick={onRead}>
                      <SparklesIcon data-icon="inline-start" />
                      AI追加読み取り
                    </Button>
                    <Button
                      disabled={!payer}
                      aria-describedby={payer || !chosen.length ? undefined : "export-problem"}
                      onClick={onExport}
                    >
                      <DownloadIcon data-icon="inline-start" />
                      全銀出力
                    </Button>
                  </div>
                </div>
              </CardFooter>
            </>
          )}
        </Card>
      </div>
    </div>
  )
}

function Placeholder({ failed }: { failed: boolean }) {
  if (failed) {
    return (
      <Empty role="status" className="py-16">
        <EmptyHeader>
          <EmptyTitle>請求書を読み込めませんでした</EmptyTitle>
          <EmptyDescription>一覧を更新してください。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <div role="status" className="flex flex-col gap-3 p-(--panel)">
      <span className="sr-only">請求書を読み込んでいます…</span>
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-12" />
      ))}
    </div>
  )
}

function Heading({ className, ...props }: React.ComponentProps<typeof TableHead>) {
  return (
    <TableHead
      scope="col"
      className={cn(
        "sticky top-0 z-10 h-11 border-y bg-muted px-[clamp(8px,1vw,16px)] text-xs font-semibold text-muted-foreground max-md:h-10.5 max-md:px-1.5 max-xs:px-1.25 max-2xs:px-0.75",
        className
      )}
      {...props}
    />
  )
}

interface GroupHeadingProps {
  group: ClientGroup
  /** 請求先を1社以上登録している。 */
  registered: boolean
  checked: boolean | "indeterminate"
  onSelect: (checked: boolean) => void
  onSettings: () => void
}

/** 請求先の見出し。1社だけでも、どの会社の支払いかを示す。 */
function GroupHeading({ group, registered, checked, onSelect, onSettings }: GroupHeadingProps) {
  const { id, name, rows } = group
  const priced = rows.filter((row) => row.total !== null)
  const cell = cn(
    "sticky top-10.75 z-[5] h-auto border-b py-2 in-[tbody:not(:nth-child(2))]:border-t max-md:top-10.25",
    id === null ? "bg-warning text-warning-foreground" : "bg-surface text-foreground"
  )
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell className={cn(cell, CHECK_CELL)}>
        <Checkbox
          aria-label={`${name}の請求書をすべて選択`}
          title={`${name}の請求書をすべて選択`}
          checked={checked}
          onCheckedChange={(value) => onSelect(value === true)}
        />
      </TableCell>
      <TableHead
        scope="rowgroup"
        colSpan={9}
        className={cn(cell, "px-[clamp(8px,1vw,16px)] font-normal whitespace-normal max-md:px-1.5")}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex min-w-0 items-center gap-1.5">
            {id === null && <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0" />}
            <strong className="text-sm font-semibold wrap-anywhere">{name}</strong>
          </span>
          <span className="text-xs whitespace-nowrap">{rows.length}件</span>
          {id === null && (
            <span className="text-xs @max-[850px]:order-last @max-[850px]:basis-full">
              {registered
                ? "請求先を決められません。請求書を開いて、支払う会社を選んでください。"
                : "請求先が登録されていません。設定で、支払う会社を登録してください。"}
              <Button
                variant="link"
                size="sm"
                className="h-auto px-1 py-0 text-xs text-current underline"
                onClick={onSettings}
              >
                設定を開く
              </Button>
            </span>
          )}
          <span className="ml-auto text-xs whitespace-nowrap">
            小計{priced.length < rows.length && `（入力済み${priced.length}件）`}{" "}
            <strong className="ml-1 text-sm font-semibold">
              {priced.length ? yen(sumOf(priced, "total")) : "—"}
            </strong>
          </span>
        </div>
      </TableHead>
    </TableRow>
  )
}

interface SortHeadingProps {
  name: SortKey
  sort: ListView["sort"]
  onSort: (key: SortKey) => void
  amount?: boolean
  className?: string
  children: React.ReactNode
}

function SortHeading({ name, sort, onSort, amount, className, children }: SortHeadingProps) {
  const direction = sort?.key === name ? (sort.descending ? "descending" : "ascending") : undefined
  const Icon =
    direction === undefined
      ? ChevronsUpDownIcon
      : direction === "ascending"
        ? ArrowUpIcon
        : ArrowDownIcon
  const next =
    direction === undefined
      ? "昇順に並べ替え"
      : direction === "ascending"
        ? "降順に並べ替え"
        : "取り込み順に戻す"
  return (
    <Heading aria-sort={direction} className={cn(amount && "text-right", className)}>
      <Button
        variant="ghost"
        size="sm"
        title={next}
        onClick={() => onSort(name)}
        className={cn(
          "-mx-1 gap-1 px-1 text-xs font-semibold hover:bg-transparent hover:text-primary",
          amount && "flex-row-reverse",
          direction && "text-primary"
        )}
      >
        <span>{children}</span>
        <Icon className="size-3.5 max-xs:size-3" aria-hidden="true" />
      </Button>
    </Heading>
  )
}

interface InvoiceRowProps {
  row: Summary
  name?: string
  /** 請求元・番号・請求先が同じ請求書がほかにもある。 */
  duplicate?: boolean
  selected: boolean
  onSelect: (checked: boolean) => void
  onStatus: (status: Status) => void
  onOpen: () => void
}

function InvoiceRow({
  row,
  name = "",
  duplicate,
  selected,
  onSelect,
  onStatus,
  onOpen,
}: InvoiceRowProps) {
  const cell =
    "h-16 border-b px-[clamp(8px,1vw,16px)] in-[tr:last-child]:border-b-0 max-md:px-1.5 max-xs:px-1.25 max-2xs:px-0.75"
  const matched = isMatched(row.match_status)
  const money = (value: number | null, className?: string) => (
    <span
      className={cn(
        value === null ? "font-normal text-muted-foreground" : "font-semibold",
        value !== null && className
      )}
    >
      {value === null ? "—" : yen(value)}
    </span>
  )

  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      className="cursor-pointer focus-within:bg-accent/50 hover:bg-accent/50 data-[state=selected]:bg-accent"
      onClick={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        // 請求書番号などを選択してコピーする操作では開かない。
        if (window.getSelection()?.toString()) return
        event.preventDefault()
        onOpen()
      }}
    >
      <TableCell
        title={`請求書を選択　${name}`}
        className={cn(cell, CHECK_CELL, "cursor-default")}
        onClick={(event) => {
          event.stopPropagation()
          if (event.target === event.currentTarget) onSelect(!selected)
        }}
      >
        <Checkbox
          aria-label={`請求書を選択　${name}`}
          checked={selected}
          onCheckedChange={(value) => onSelect(value === true)}
        />
      </TableCell>
      <TableCell className={cn(cell, "w-[24%] max-w-0 @max-[1201px]:w-[21%] @max-[781px]:w-full")}>
        <Button asChild variant="link" className="h-auto max-w-full justify-start p-0">
          <a id={`invoice-${row.id}`} href={`/invoices/${row.id}`} title={row.issuer ?? undefined}>
            <span className="truncate">{row.issuer ?? "請求元未入力"}</span>
          </a>
        </Button>
        <small
          title={row.filename}
          className="mt-1 block truncate text-xs text-muted-foreground max-xs:text-[11px]"
        >
          <span className="@max-[1001px]:hidden">{row.filename}</span>
          <span className="@min-[1001px]:hidden">
            {row.invoice_number && !duplicate ? `番号 ${row.invoice_number}` : row.filename}
          </span>
        </small>
        {row.client_id === null && (
          <small
            title={row.recipient ?? undefined}
            className="mt-1 block truncate text-xs text-warning-foreground max-xs:text-[11px]"
          >
            宛名 {row.recipient ?? "記載なし"}
          </small>
        )}
        <small className="mt-1 hidden text-xs text-muted-foreground max-xs:text-[11px] @max-[681px]:block">
          期限 {day(row.due_on, "—")}
        </small>
      </TableCell>
      <TableCell
        title={row.invoice_number ?? undefined}
        className={cn(
          cell,
          "max-w-32 truncate text-[13px] text-muted-foreground",
          WIDE_ONLY.number
        )}
      >
        {row.invoice_number ?? "—"}
      </TableCell>
      <TableCell className={cn(cell, WIDE_ONLY.issued)}>{day(row.issued_on, "—")}</TableCell>
      <TableCell className={cn(cell, WIDE_ONLY.due)}>{day(row.due_on, "—")}</TableCell>
      <TableCell className={cn(cell, "text-right text-[15px] max-lg:text-sm max-xs:text-[13px]")}>
        <span className="mr-1 hidden text-[11px] font-normal text-muted-foreground @max-[526px]:inline">
          請求
        </span>
        {money(row.total)}
        <small className="mt-1 hidden text-xs @max-[526px]:block">
          <span className="mr-1 text-[11px] text-muted-foreground">振込</span>
          {money(row.amount, "text-primary")}
        </small>
      </TableCell>
      <TableCell className={cn(cell, "text-right text-[15px] max-lg:text-sm", WIDE_ONLY.amount)}>
        {money(row.amount, "text-primary")}
      </TableCell>
      <TableCell className={cn(cell, WIDE_ONLY.match)}>
        <Badge variant={matched ? "outline" : "destructive"}>
          {matched && <CheckIcon data-icon="inline-start" aria-hidden="true" />}
          {matched ? (row.match_status === "normalized" ? "表記差あり" : "一致") : "要確認"}
        </Badge>
      </TableCell>
      <TableCell
        className={cn(cell, STATUS_CELL, "cursor-default")}
        // メニューの項目を選んだ時も、行の操作として扱わない。
        onClick={(event) => event.stopPropagation()}
      >
        <StatusMenu name={name} current={row} align="end" onSelect={onStatus} />
        {!matched && (
          <span className="mt-1 hidden text-xs font-medium text-destructive max-xs:text-[11px] @max-[850px]:block">
            口座要確認
          </span>
        )}
      </TableCell>
      <TableCell className={cn(cell, "pr-5 pl-0 text-muted-foreground", WIDE_ONLY.open)}>
        <ChevronRightIcon className="size-4" aria-hidden="true" />
      </TableCell>
    </TableRow>
  )
}
