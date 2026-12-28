"use client"

import { useEffect, useId, useRef, useState } from "react"
import type { Spec } from "@invoice/schemas"

import { DateInput } from "@/components/date-input"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"
import { choiceLabel, day, displayValue, number, parseNumber } from "@/lib/format"
import { choicesOf, fieldKind, titleOf } from "@/lib/schema"
import { cn } from "@/lib/utils"

const NUMERIC_CODES = new Set(["bank_code", "branch_code", "account_number", "client_code"])

interface ValueFieldProps {
  name: string
  spec: Spec
  value: unknown
  onChange: (value: unknown) => void
  readOnly?: boolean
  /** 複数行で入力する文章。 */
  long?: boolean
  /** 空にしたときの値。請求書の項目は「記載なし」を表す null にする。 */
  empty?: null | ""
  /** 明細表では行番号を含む名前を読み上げ、見出しを目に見える形で繰り返さない。 */
  hiddenLabel?: string
  compact?: boolean
  emphasized?: boolean
  className?: string
}

/** JSON Schemaの1項目に対応する入力欄。閲覧専用でも値を選択してコピーできる。 */
export function ValueField(props: ValueFieldProps) {
  const { name, spec, value, onChange, readOnly, long, empty = null, compact, emphasized } = props
  const id = useId()
  const [problem, setProblem] = useState("")
  const kind = fieldKind(name, spec)
  const numeric = kind === "integer" || kind === "number"
  const shared = {
    id,
    name,
    "aria-label": props.hiddenLabel,
    "aria-invalid": Boolean(problem) || undefined,
    "aria-describedby": problem ? `${id}-problem` : undefined,
    className: cn(
      "bg-background read-only:bg-muted",
      compact ? "h-9 px-1.5 py-1 text-base placeholder:text-xs md:text-[13px]" : "h-10",
      numeric && "text-right",
      emphasized && "text-base font-semibold md:text-base"
    ),
  }
  // 入力途中の文字を変えずに持ち、空白だけの値は入力を終えてから記載なしにする。
  const text = {
    ...shared,
    value: value == null ? "" : String(value),
    readOnly,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange(event.target.value === "" ? empty : event.target.value),
    onBlur: () => {
      if (!readOnly && typeof value === "string" && value && !value.trim()) onChange(empty)
    },
  }

  let control: React.ReactNode
  if (readOnly && kind !== "json" && !long) {
    const shown = kind === "date" ? day(text.value, "") : displayValue(name, value, "")
    control = <Input {...shared} readOnly value={shown} placeholder={compact ? "—" : "記載なし"} />
  } else if (kind === "choice") {
    const choices = choicesOf(spec)
    control = (
      <NativeSelect
        {...shared}
        className={cn(
          "w-full bg-background",
          compact ? "[&>select]:pr-6 [&>select]:pl-1.5" : "[&>select]:h-10"
        )}
        value={value == null ? "" : String(value)}
        onChange={(event) =>
          onChange(choices.find((choice) => String(choice) === event.target.value) ?? empty)
        }
      >
        <NativeSelectOption value="">未選択</NativeSelectOption>
        {choices.map((choice) => (
          <NativeSelectOption key={String(choice)} value={String(choice)}>
            {choiceLabel(name, choice)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    )
  } else if (kind === "json") {
    control = (
      <JsonInput
        {...shared}
        className="min-h-32 bg-background font-mono text-xs read-only:bg-muted"
        value={value}
        readOnly={readOnly}
        onChange={onChange}
        onProblem={setProblem}
      />
    )
  } else if (numeric) {
    control = (
      <NumberInput
        {...shared}
        integer={kind === "integer"}
        value={typeof value === "number" ? value : null}
        onChange={onChange}
        onProblem={setProblem}
      />
    )
  } else if (long) {
    control = (
      <Textarea
        {...text}
        placeholder={name === "period" ? titleOf(name, spec) : undefined}
        className={cn(
          "bg-background read-only:bg-muted",
          compact ? "min-h-12 px-1.5 py-1 md:text-[13px]" : "min-h-20",
          compact && name === "period" && "min-h-9 resize-none px-1 placeholder:text-xs md:text-xs"
        )}
      />
    )
  } else if (kind === "date") {
    control = (
      <DateInput
        {...shared}
        label={props.hiddenLabel ?? titleOf(name, spec)}
        className={compact ? "h-9" : "h-10"}
        value={text.value}
        onChange={(date) => onChange(date || empty)}
        onProblem={setProblem}
      />
    )
  } else {
    control = (
      <Input
        {...text}
        inputMode={NUMERIC_CODES.has(name) ? "numeric" : undefined}
        autoComplete="off"
        spellCheck={false}
      />
    )
  }

  return (
    <Field className={cn("min-w-0 gap-1.5", props.className)} data-invalid={Boolean(problem)}>
      {!props.hiddenLabel && (
        <FieldLabel htmlFor={id} className="text-[13px] text-muted-foreground">
          {titleOf(name, spec)}
        </FieldLabel>
      )}
      {control}
      {problem && (
        <FieldError id={`${id}-problem`} className="text-xs">
          {problem}
        </FieldError>
      )}
    </Field>
  )
}

type InputProps = Omit<React.ComponentProps<"input">, "value" | "onChange" | "type">

/** 形式の誤りをフォームの検査に伝え、直すまで保存やタブの切り替えを止める。 */
function useProblem<T extends HTMLInputElement | HTMLTextAreaElement>(
  problem: string,
  onProblem: (problem: string) => void
) {
  const control = useRef<T>(null)
  useEffect(() => {
    control.current?.setCustomValidity(problem)
    onProblem(problem)
  }, [problem, onProblem])
  return control
}

/**
 * 数値欄。type="number" は全角数字を受け付けず、表示を送る操作で値が変わるため使わない。
 * 入力中の文字は変えずに保ち、確定した値を桁区切りで表示する。
 */
function NumberInput({
  value,
  integer,
  onChange,
  onProblem,
  ...props
}: InputProps & {
  value: number | null
  integer: boolean
  onChange: (value: number | null) => void
  onProblem: (problem: string) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const parsed = text === null ? value : parseNumber(text, integer)
  const broken = parsed !== null && Number.isNaN(parsed)
  // 転記やAI結果の反映で外から値が変わったら、入力中の文字より新しい値を優先する。
  const editing = text !== null && (broken ? null : parsed) === value
  const message = `${integer ? "整数" : "数値"}で入力してください。`
  const control = useProblem<HTMLInputElement>(editing && broken ? message : "", onProblem)
  return (
    <Input
      {...props}
      ref={control}
      inputMode={integer ? "numeric" : "decimal"}
      autoComplete="off"
      value={editing ? text : value === null ? "" : number(value)}
      onChange={(event) => {
        const next = parseNumber(event.target.value, integer)
        const invalid = Number.isNaN(next)
        event.currentTarget.setCustomValidity(invalid ? message : "")
        setText(event.target.value)
        onChange(invalid ? null : next)
      }}
      onBlur={() => {
        if (!broken) setText(null)
      }}
    />
  )
}

function JsonInput({
  value,
  onChange,
  onProblem,
  ...props
}: Omit<React.ComponentProps<"textarea">, "value" | "onChange"> & {
  value: unknown
  onChange: (value: unknown) => void
  onProblem: (problem: string) => void
}) {
  const [text, setText] = useState<{ value: unknown; text: string; broken: boolean } | null>(null)
  const editing = text !== null && text.value === value
  const message = "JSONの記述を確認してください。"
  const control = useProblem<HTMLTextAreaElement>(editing && text.broken ? message : "", onProblem)
  return (
    <Textarea
      {...props}
      ref={control}
      spellCheck={false}
      value={editing ? text.text : value == null ? "" : JSON.stringify(value, null, 2)}
      onChange={(event) => {
        const input = event.target.value
        let next = value
        let broken = false
        try {
          next = input.trim() ? JSON.parse(input) : null
        } catch {
          broken = true
        }
        event.currentTarget.setCustomValidity(broken ? message : "")
        setText({ value: next, text: input, broken })
        // 書きかけでも未保存として扱う。解析できるまでは直前の値を保ち、保存を止める。
        onChange(next)
      }}
    />
  )
}
