"use client"

import { createContext, use, useCallback, useRef, useState, type RefObject } from "react"

import { messageOf } from "@/lib/api"

/** 画面全体で実行中の操作の数。0になるまで、ページの移動や終了で中断させない。 */
export const RunningContext = createContext<RefObject<number>>({ current: 0 })

export interface Task {
  busy: boolean
  error: string
  setError: (message: string) => void
  /** 実行中は二重に始めない。失敗した理由は error に残し、結果は undefined になる。 */
  run: <T>(action: () => Promise<T>) => Promise<T | undefined>
}

export function useTask(): Task {
  const runningRef = use(RunningContext)
  const active = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const run = useCallback(
    async <T,>(action: () => Promise<T>) => {
      if (active.current) return
      active.current = true
      runningRef.current += 1
      setBusy(true)
      setError("")
      try {
        return await action()
      } catch (problem) {
        setError(messageOf(problem))
      } finally {
        active.current = false
        runningRef.current -= 1
        setBusy(false)
      }
    },
    [runningRef]
  )
  return { busy, error, setError, run }
}
