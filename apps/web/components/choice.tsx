"use client"

import { useId } from "react"

import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldLabel } from "@/components/ui/field"

interface ChoiceProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  children: React.ReactNode
}

export function Choice({ checked, onChange, disabled, children }: ChoiceProps) {
  const id = useId()
  return (
    <Field orientation="horizontal" className="w-auto gap-2.5" data-disabled={disabled}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <FieldLabel
        htmlFor={id}
        className="cursor-pointer border-0 bg-transparent! py-1 leading-relaxed wrap-anywhere"
      >
        {children}
      </FieldLabel>
    </Field>
  )
}
