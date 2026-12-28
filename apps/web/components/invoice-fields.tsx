"use client"

import type { Client, Data, Draft, Invoice, Review } from "@invoice/schemas"
import { CopyPlusIcon } from "lucide-react"

import { ClientField, UnassignedNotice } from "@/components/client-field"
import { LineItems } from "@/components/line-items"
import { MatchNotice } from "@/components/match-notice"
import { Notice } from "@/components/notice"
import { Button } from "@/components/ui/button"
import { FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { ValueField } from "@/components/value-field"
import { yen } from "@/lib/format"
import {
  AMOUNT_FIELDS,
  amountOf,
  BANK_FIELDS,
  extraFields,
  SUMMARY_FIELDS,
  TABLE_FIELDS,
  tableRows,
  textOf,
  titleOf,
} from "@/lib/schema"
import { cn } from "@/lib/utils"

type PanelReview = Pick<Review, "warning" | "totals" | "difference" | "client_name"> & {
  match: Review["match"] | null
  /** null は未分類、undefined は照合の返答待ち。 */
  client_id: number | null | undefined
}

/** 照合の返答を待つ間、入力が変わった列の結果だけを隠す。金額と一致判定は常にサーバーの値。 */
export function currentReview(draft: Draft, previous: Draft, result: Review): PanelReview {
  const same = (name: string) => draft.data[name] === previous.data[name]
  function sameColumn(table: string, key: string) {
    if (same(table)) return true
    const a = draft.data[table]
    const b = previous.data[table]
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((row, i) => row?.[key] === b[i]?.[key])
    )
  }
  // 口座は請求先ごとのマスターと照合する。請求先を変えたら、前の会社での一致を残さない。
  const sameClient = same("recipient")
  return {
    client_id: sameClient ? result.client_id : undefined,
    client_name: sameClient ? result.client_name : null,
    match: sameClient && same("issuer") && BANK_FIELDS.every(same) ? result.match : null,
    difference: draft.amount === previous.amount && same("total") ? result.difference : null,
    warning: AMOUNT_FIELDS.every(same) && TABLE_FIELDS.every(same) ? result.warning : null,
    totals: {
      items: sameColumn("items", "amount") ? result.totals.items : null,
      base: sameColumn("tax_breakdown", "base") ? result.totals.base : null,
      tax: sameColumn("tax_breakdown", "tax") ? result.totals.tax : null,
    },
  }
}

interface PanelProps {
  schema: Invoice["schema"]
  clients: Client[]
  /** 取り込んだ時に読み取った値。 */
  extracted: Data
  pages: number
  draft: Draft
  review: PanelReview | null
  readOnly: boolean
  onEdit: (change: Partial<Draft>) => void
  onEditData: (name: string, value: unknown) => void
  onShowPage: (page: number) => void
  onSettings: () => void
}

interface GroupProps {
  title?: string
  className?: string
  children: React.ReactNode
}

function Group({ title, className, children }: GroupProps) {
  return (
    <FieldSet className="min-w-0 gap-0 not-first:mt-5">
      {title && <FieldLegend variant="label">{title}</FieldLegend>}
      <FieldGroup className={cn("grid grid-cols-2 gap-3 max-2xs:grid-cols-1", className)}>
        {children}
      </FieldGroup>
    </FieldSet>
  )
}

const WIDE = new Set(["issuer", "total", "notes", "account_holder_kana", "fee_bearer"])

function SchemaGroup({
  title,
  names,
  wide,
  schema,
  clients,
  extracted,
  draft,
  review,
  readOnly,
  onEditData,
}: PanelProps & { title?: string; names: string[]; wide?: boolean }) {
  const known = names.flatMap((name) => {
    // 請求先は支払いに必ず要る。独自のスキーマで抽出しない場合も、人が会社を選べるようにする。
    const spec = schema.properties[name] ?? (name === "recipient" && { title: "請求先" })
    return spec ? [[name, spec] as const] : []
  })
  if (!known.length) return null
  return (
    <Group title={title}>
      {known.map(([name, spec]) =>
        name === "recipient" ? (
          <ClientField
            key={name}
            title={titleOf(name, spec)}
            clients={clients}
            clientId={review?.client_id}
            clientName={review?.client_name ?? null}
            value={textOf(draft.data, name)}
            extracted={textOf(extracted, name)}
            readOnly={readOnly}
            onChange={(value) => onEditData(name, value)}
          />
        ) : (
          <ValueField
            key={name}
            name={name}
            spec={spec}
            value={draft.data[name]}
            onChange={(value) => onEditData(name, value)}
            readOnly={readOnly}
            long={name === "notes"}
            emphasized={name === "total"}
            className={wide || WIDE.has(name) ? "col-span-full" : undefined}
          />
        )
      )}
    </Group>
  )
}

/** 口座の照合結果。請求先が決まるまでは、どのマスターとも照合できない。 */
function BankMatch({
  clients,
  draft,
  review,
  readOnly,
  detailed,
  onSettings,
}: PanelProps & { detailed?: boolean }) {
  if (!review) return null
  if (review.client_id === null) {
    return (
      <UnassignedNotice
        registered={clients.length > 0}
        value={textOf(draft.data, "recipient")}
        match={review.match}
        readOnly={readOnly}
        onSettings={onSettings}
      />
    )
  }
  if (!review.match) return <Skeleton className={detailed ? "h-22 w-full" : "h-5 w-40"} />
  return <MatchNotice match={review.match} detailed={detailed} />
}

export function SummaryPanel(props: PanelProps) {
  const { review } = props
  return (
    <>
      <div className="mb-4 flex flex-col gap-2.5">
        <BankMatch {...props} />
        {review?.warning && (
          <Notice tone="warning" live>
            {review.warning}
          </Notice>
        )}
      </div>
      <div>
        <SchemaGroup {...props} names={SUMMARY_FIELDS} />
        <SchemaGroup {...props} title="請求金額（円）" names={AMOUNT_FIELDS} />
        <SchemaGroup {...props} names={["notes"]} />
        <SchemaGroup {...props} title="追加項目" names={extraFields(props.schema)} wide />
      </div>
    </>
  )
}

export function ItemsPanel(props: PanelProps) {
  const { schema, draft, review, pages, readOnly, onEditData, onShowPage } = props
  function sum(table: string, key: string, value: number | null | undefined) {
    const rows = draft.data[table]
    if (!Array.isArray(rows) || !rows.length) return "—"
    const missing = rows.findIndex((row) => row?.[key] == null)
    if (missing >= 0) return `${missing + 1}行目が未入力`
    return yen(value, "—")
  }
  const totals: [string, string][] = []
  if (schema.properties.items)
    totals.push(["明細の記載額合計", sum("items", "amount", review?.totals.items)])
  if (schema.properties.tax_breakdown) {
    totals.push(
      ["税率別の対象額合計", sum("tax_breakdown", "base", review?.totals.base)],
      ["税率別の消費税合計", sum("tax_breakdown", "tax", review?.totals.tax)]
    )
  }
  return (
    <div className="flex flex-col gap-5">
      <div role="status" aria-label="金額の照合">
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-3 max-xs:grid-cols-2">
          {totals.map(([label, value]) => (
            <div key={label} className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-base font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {review?.warning && (
        <Notice tone="warning" live>
          {review.warning}
        </Notice>
      )}
      {TABLE_FIELDS.map((name) => {
        const spec = schema.properties[name]
        if (!spec) return null
        const table = tableRows(draft.data[name], spec)
        if (table) {
          return (
            <LineItems
              key={name}
              title={titleOf(name, spec)}
              fields={table.fields}
              rows={table.rows}
              pages={pages}
              readOnly={readOnly}
              onChange={(rows) => onEditData(name, rows)}
              onShowPage={onShowPage}
            />
          )
        }
        return (
          <ValueField
            key={name}
            name={name}
            spec={{ ...spec, type: spec.type ?? "array" }}
            value={draft.data[name]}
            readOnly={readOnly}
            onChange={(value) => onEditData(name, value)}
          />
        )
      })}
    </div>
  )
}

export function BankPanel(props: PanelProps) {
  const { draft, review, readOnly, onEdit } = props
  const total = amountOf(draft.data, "total")
  const difference = review?.difference ?? null
  return (
    <>
      <div className="mb-4 flex flex-col gap-2.5">
        <BankMatch {...props} detailed />
        {review?.warning && (
          <Notice tone="warning" live>
            {review.warning}
          </Notice>
        )}
      </div>
      <div>
        <Group>
          <div className="col-span-full flex flex-col gap-1.5">
            <ValueField
              name="amount"
              spec={{ type: "integer", title: "実際の振込額（円）" }}
              value={draft.amount}
              onChange={(value) => onEdit({ amount: value as number | null })}
              readOnly={readOnly}
              emphasized
            />
            <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
              {!readOnly && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={total === null || total <= 0}
                  onClick={() => onEdit({ amount: total })}
                >
                  <CopyPlusIcon data-icon="inline-start" />
                  請求額 {yen(total)} を転記
                </Button>
              )}
              {difference !== null && (
                <p role="status" className="ml-auto text-[13px] text-muted-foreground">
                  請求額との差額{" "}
                  <strong
                    className={cn(
                      "font-semibold",
                      difference === 0 ? "text-foreground" : "text-warning-foreground"
                    )}
                  >
                    {yen(difference)}
                  </strong>
                </p>
              )}
            </div>
          </div>
          <ValueField
            name="memo"
            spec={{ type: "string", title: "メモ・差額の理由" }}
            value={draft.memo}
            onChange={(value) => onEdit({ memo: String(value ?? "") })}
            readOnly={readOnly}
            long
            empty=""
            className="col-span-full"
          />
        </Group>
        <SchemaGroup {...props} title="振込口座" names={BANK_FIELDS} />
      </div>
    </>
  )
}
