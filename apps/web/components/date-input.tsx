"use client"

import { useEffect, useRef, useState } from "react"
import { format, parseISO } from "date-fns"
import { ja } from "react-day-picker/locale/ja"
import { CalendarIcon } from "lucide-react"

import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { day, parseDay } from "@/lib/format"
import { cn } from "@/lib/utils"

interface DateInputProps {
  id: string
  name: string
  value: string
  label: string
  onChange: (value: string) => void
  onProblem: (message: string) => void
  "aria-label"?: string
  "aria-invalid"?: boolean
  "aria-describedby"?: string
  "aria-required"?: boolean
  className?: string
}

/** 年・月・日の順に手入力するか、日本語のカレンダーから選択する。 */
export function DateInput({
  value,
  label,
  onChange,
  onProblem,
  className,
  ...props
}: DateInputProps) {
  const control = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<{ text: string; value: string } | null>(null)
  const text = editing?.value === value ? editing.text : day(value, "")
  const iso = parseDay(value)
  const selected = iso ? parseISO(iso) : undefined

  // 比較画面からの反映など、外から値が差し替わった場合も前のエラーを残さない。
  useEffect(() => {
    if (parseDay(value) !== null && control.current?.validity.customError) {
      control.current.setCustomValidity("")
      onProblem("")
    }
  }, [value, onProblem])

  function change(raw: string) {
    const date = parseDay(raw)
    const problem = date === null ? "年/月/日の順で実在する日付を入力してください。" : ""
    control.current?.setCustomValidity(problem)
    // 書きかけの値も編集中として扱い、正しい日付になるまで保存させない。
    const next = date ?? raw
    setEditing({ text: raw, value: next })
    onProblem("")
    onChange(next)
  }

  return (
    <InputGroup className={cn("has-user-invalid:border-destructive", className)}>
      <InputGroupInput
        {...props}
        ref={control}
        inputMode="numeric"
        placeholder="YYYY/MM/DD"
        autoComplete="off"
        value={text}
        onChange={(event) => change(event.target.value)}
        // ボタンの押下途中にフォームの高さが変わらないよう、説明文は検証時に表示する。
        onInvalid={(event) => onProblem(event.currentTarget.validationMessage)}
        onBlur={(event) => {
          if (event.currentTarget.validity.valid) setEditing(null)
        }}
      />
      <InputGroupAddon align="inline-end">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <InputGroupButton size="icon-xs" aria-label={`${label}をカレンダーで選択`}>
              <CalendarIcon />
            </InputGroupButton>
          </PopoverTrigger>
          <PopoverContent
            aria-label={`${label}を選択`}
            align="end"
            collisionPadding={10}
            onOpenAutoFocus={(event) => {
              // ダイアログ内でも、月送りではなく選択日または今日から矢印キーで移動する。
              if (!(event.currentTarget instanceof HTMLElement)) return
              const day = event.currentTarget.querySelector<HTMLButtonElement>(
                '[data-day][tabindex="0"]'
              )
              if (day) {
                event.preventDefault()
                day.focus()
              }
            }}
            className="max-h-(--radix-popover-content-available-height) w-auto overflow-y-auto p-0"
          >
            <Calendar
              mode="single"
              required
              locale={ja}
              defaultMonth={selected}
              selected={selected}
              autoFocus
              onSelect={(date) => {
                change(format(date, "yyyy-MM-dd"))
                setEditing(null)
                setOpen(false)
              }}
            />
          </PopoverContent>
        </Popover>
      </InputGroupAddon>
    </InputGroup>
  )
}
