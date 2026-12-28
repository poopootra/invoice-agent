"use client"

import { useEffect, useRef, useState } from "react"
import type { Destinations } from "@invoice/schemas"
import { CircleAlertIcon, CircleCheckIcon, CircleMinusIcon, ClockIcon } from "lucide-react"

import { Choice } from "@/components/choice"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/notice"
import { useTask } from "@/components/task"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { api, ApiError, messageOf } from "@/lib/api"

export interface ReadTarget {
  id: number
  name: string
  pages: number
}

interface Job {
  target: ReadTarget
  provider: string
  state: "waiting" | "running" | "done" | "failed" | "skipped"
  error?: string
}

const ICONS = {
  waiting: <ClockIcon aria-hidden="true" className="text-muted-foreground" />,
  running: <Spinner role="presentation" aria-hidden="true" className="text-brand" />,
  done: <CircleCheckIcon aria-hidden="true" className="text-brand" />,
  failed: <CircleAlertIcon aria-hidden="true" className="text-destructive" />,
  skipped: <CircleMinusIcon aria-hidden="true" className="text-muted-foreground" />,
}
const STATES = {
  waiting: "待機中",
  running: "読み取り中",
  done: "完了",
  failed: "失敗",
  skipped: "中止",
}

interface ReadDialogProps {
  /** 一覧で選んだ請求書か、詳細で開いている請求書。 */
  targets: ReadTarget[]
  /** 1件以上の読取結果が保存された後に呼ぶ。 */
  onRead?: (ids: number[]) => Promise<void>
  /** 読取結果を開く。対象が1件ですべて成功したときは、終わりしだい呼ぶ。 */
  onShow: (id: number) => void
  onClose: () => void
}

/** 送信先のAIを選んでから、1件ずつ読み取って比較に加える。CLIの compare に当たる。 */
export function ReadDialog({ targets, onRead, onShow, onClose }: ReadDialogProps) {
  const task = useTask()
  const { setError } = task
  const single = targets.length === 1
  const [destinations, setDestinations] = useState<Destinations | null>(null)
  const [chosenProviders, setChosenProviders] = useState<ReadonlySet<string>>(new Set())
  const [jobs, setJobs] = useState<Job[]>([])
  const [stopping, setStopping] = useState(false)
  const stopped = useRef(false)

  useEffect(() => {
    let current = true
    api.providers().then(
      (result) => {
        if (!current) return
        setDestinations(result)
        setChosenProviders(new Set([result.configured]))
      },
      (error) => {
        if (current) setError(messageOf(error))
      }
    )
    return () => {
      current = false
    }
  }, [setError])

  const providers = destinations?.providers.filter((name) => chosenProviders.has(name)) ?? []
  const pages = targets.reduce((sum, target) => sum + target.pages, 0)
  const count = targets.length * providers.length
  const started = jobs.length > 0
  const finished = jobs.filter((job) => job.state !== "waiting" && job.state !== "running").length
  const running = jobs.find((job) => job.state === "running")

  /** 順に送信する。1件だけの対象をすべて読み取れたら、その請求書の番号を返す。 */
  async function read(configured: string): Promise<number | undefined> {
    const queue: Job[] = targets.flatMap((target) =>
      providers.map((provider) => ({ target, provider, state: "waiting" }))
    )
    const update = (index: number, change: Partial<Job>) => {
      queue[index] = { ...(queue[index] as Job), ...change }
      setJobs([...queue])
    }
    stopped.current = false
    const saved = new Set<number>()
    for (const [index, { target, provider }] of [...queue].entries()) {
      if (stopped.current) {
        update(index, { state: "skipped" })
        continue
      }
      update(index, { state: "running" })
      try {
        await api.compare(target.id, provider, configured)
        saved.add(target.id)
        update(index, { state: "done" })
      } catch (error) {
        update(index, { state: "failed", error: messageOf(error) })
        // 送信先の不一致や通信の切断は、残りを続けても同じ理由で失敗する。
        if (!(error instanceof ApiError) || error.status !== 200) stopped.current = true
      }
    }
    if (saved.size) await onRead?.([...saved])
    if (single && queue.every((job) => job.state === "done")) return targets[0]?.id
  }

  async function start(configured: string) {
    const id = await task.run(() => read(configured))
    if (id !== undefined) onShow(id)
  }

  function choose(name: string, checked: boolean) {
    const next = new Set(chosenProviders)
    if (checked) next.add(name)
    else next.delete(name)
    setChosenProviders(next)
  }

  return (
    <Modal
      title="AI追加読み取り"
      size={single ? "small" : "medium"}
      task={task}
      onClose={onClose}
      footer={
        task.busy ? (
          <Button
            variant="outline"
            disabled={stopping || finished + 1 >= jobs.length}
            onClick={() => {
              stopped.current = true
              setStopping(true)
            }}
          >
            {stopping ? "この読み取りが終わると止まります" : "残りを中止"}
          </Button>
        ) : started ? (
          <Button onClick={onClose}>閉じる</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              キャンセル
            </Button>
            <Button
              disabled={!count}
              onClick={() => destinations && void start(destinations.configured)}
            >
              {count ? `${count}件を送信して読み取る` : "送信して読み取る"}
            </Button>
          </>
        )
      }
    >
      {started ? (
        <>
          <div className="flex flex-col gap-2">
            <p role="status" className="text-[13px] font-semibold wrap-anywhere">
              {running
                ? `${finished + 1} / ${jobs.length}　${running.target.name} を ${running.provider} で読み取っています…`
                : `完了 ${jobs.filter((job) => job.state === "done").length}件　／　全${jobs.length}件`}
            </p>
            <Progress aria-label="読み取りの進み具合" value={(100 * finished) / jobs.length} />
            {running && (
              <p className="text-xs text-muted-foreground">
                1件ごとに数分かかる場合があります。終わるまで画面を閉じないでください。
              </p>
            )}
          </div>
          <ItemGroup aria-label="読み取りの結果">
            {jobs.map((job) => (
              <Item
                role="listitem"
                variant="outline"
                size="sm"
                key={`${job.target.id} ${job.provider}`}
              >
                <ItemMedia variant="icon">{ICONS[job.state]}</ItemMedia>
                <ItemContent className="min-w-0 wrap-anywhere">
                  <ItemTitle className="line-clamp-none">{job.target.name}</ItemTitle>
                  <ItemDescription className="line-clamp-none">{job.provider}</ItemDescription>
                  {job.error && <p className="text-destructive">{job.error}</p>}
                </ItemContent>
                <ItemActions>
                  {job.state === "done" && !task.busy ? (
                    <Button variant="outline" size="sm" onClick={() => onShow(job.target.id)}>
                      結果を見る
                    </Button>
                  ) : (
                    <Badge variant={job.error ? "destructive" : "outline"}>
                      {STATES[job.state]}
                    </Badge>
                  )}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </>
      ) : (
        <>
          <FieldSet className="gap-1">
            <FieldLegend variant="label" className="mb-1 font-semibold">
              送信先のAI
            </FieldLegend>
            {destinations ? (
              <FieldGroup className="gap-1">
                {destinations.providers.map((name) => (
                  <Choice
                    key={name}
                    checked={chosenProviders.has(name)}
                    onChange={(checked) => choose(name, checked)}
                  >
                    <span>
                      {name}
                      {name === destinations.configured && (
                        <Badge variant="secondary" className="ml-2">
                          既定
                        </Badge>
                      )}
                    </span>
                  </Choice>
                ))}
              </FieldGroup>
            ) : (
              <p role="status" className="py-1 text-[13px] text-muted-foreground">
                {task.error ? "送信先を確認できません。" : "送信先を確認しています…"}
              </p>
            )}
          </FieldSet>
          {count > 0 && (
            <Notice tone="warning" live>
              {single ? targets[0]?.name : `選択した${targets.length}件`}の全{pages}
              ページの画像と抽出ルール・スキーマを {providers.join(" と ")} に送信します。
            </Notice>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">
            比較用の読み取りです。請求書の状態と編集欄の値は変わりません。
          </p>
        </>
      )}
    </Modal>
  )
}
