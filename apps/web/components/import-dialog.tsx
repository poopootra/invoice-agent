"use client"

import { useEffect, useEffectEvent, useId, useRef, useState } from "react"
import type { ImportMethod } from "@invoice/schemas"
import { ChevronDownIcon, FileJsonIcon, UploadIcon } from "lucide-react"
import { toast } from "sonner"

import { Modal } from "@/components/modal"
import { Notice } from "@/components/notice"
import { SourceFolder } from "@/components/source-folder"
import { useTask } from "@/components/task"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item"
import { Progress } from "@/components/ui/progress"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, ApiError, messageOf } from "@/lib/api"
import {
  NO_CANDIDATES,
  resolveEntries,
  sortOut,
  type Candidates,
  type ExcludedFile,
} from "@/lib/import"
import {
  droppedFiles,
  identifyPdf,
  pickedFiles,
  readUtf8,
  type Identified,
  type PickedFile,
} from "@/lib/pdf"
import { cn } from "@/lib/utils"

type Mode = ImportMethod["mode"]

interface TextFile {
  name: string
  text: string
}

interface ImportDialogProps {
  provider: string
  /** 一覧へドロップしたPDF。 */
  dropped?: Promise<PickedFile[]>
  /** 1件以上を台帳で確認できた後に呼ぶ。 */
  onImported: () => Promise<void>
  onClose: () => void
}

/** 原本フォルダの中のPDFを選び、手入力・AI・JSONのいずれかで登録する。CLIの import に当たる。 */
export function ImportDialog({ provider, dropped, onImported, onClose }: ImportDialogProps) {
  const task = useTask()
  const { busy, run, setError } = task
  const [saved, setSaved] = useState("")
  const [folder, setFolder] = useState("")
  const [entries, setEntries] = useState<Identified[]>([])
  const [location, setLocation] = useState("")
  const [candidates, setCandidates] = useState<Candidates>(NO_CANDIDATES)
  const [failures, setFailures] = useState<ExcludedFile[]>([])
  const [status, setStatus] = useState("")
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [stopping, setStopping] = useState(false)
  const [mode, setMode] = useState<Mode>("manual")
  const [json, setJson] = useState<TextFile | null>(null)
  const [schema, setSchema] = useState<TextFile | null>(null)
  const stopped = useRef(false)

  const { ready, excluded } = candidates
  const configured = saved !== "" && folder.trim() === saved
  const problems = [...failures, ...excluded]

  function reset(message = "") {
    setCandidates(NO_CANDIDATES)
    setFailures([])
    setStatus(message)
    setError("")
  }

  function offer(found: Candidates) {
    setCandidates(found)
    setStatus(
      `取り込めるPDF　${found.ready.length}件${
        found.excluded.length ? `　／　対象外 ${found.excluded.length}件` : ""
      }`
    )
  }

  /** ブラウザで選んだPDFを、設定済みのフォルダの原本と照合する。 */
  async function match(source: string, files: Identified[]) {
    if (!files.length) return reset()
    if (!source) {
      return reset(`${files.length}件を選択中です。原本フォルダを設定して照合してください。`)
    }
    reset("原本フォルダで照合しています…")
    try {
      offer(await resolveEntries(source, files))
    } catch (error) {
      setStatus("")
      throw error
    }
  }

  async function select(source: string, files: PickedFile[] | Promise<PickedFile[]>) {
    setEntries([])
    reset("PDFを確認しています…")
    let picked: PickedFile[]
    try {
      picked = await files
    } catch {
      setStatus("")
      throw new Error("選択したPDFやフォルダを開けません。アクセス権限を確認してください。")
    }
    const found: Identified[] = []
    for (const [index, file] of picked.entries()) {
      if (picked.length > 1) setStatus(`PDFを確認しています…　${index + 1} / ${picked.length}`)
      const entry = await identifyPdf(file)
      if (entry) found.push(entry)
    }
    setEntries(found)
    if (!found.length) {
      return reset("PDFが見つかりません。ファイルまたはフォルダを選び直してください。")
    }
    await match(source, found)
  }

  async function saveFolder(path: string) {
    const result = await api.setSource(path)
    setSaved(result.folder)
    setFolder(result.folder)
    await match(result.folder, entries)
  }

  const start = useEffectEvent(() =>
    run(async () => {
      const source = await api.source()
      setSaved(source.folder)
      setFolder(source.folder)
      if (dropped) await select(source.folder, dropped)
    })
  )
  useEffect(() => {
    void start()
  }, [])

  function methodOf(): ImportMethod {
    if (mode === "ai") return { mode, provider }
    if (mode === "json") return { mode, extracted: json?.text ?? "" }
    return { mode: "manual" }
  }

  /** 通信の切断と設定の変更は、残りを続けても同じ理由で失敗する。JSONは直して試し直せる。 */
  function stops(error: unknown): boolean {
    return mode === "json" || !(error instanceof ApiError) || [0, 409].includes(error.status)
  }

  async function submit() {
    const method = methodOf()
    const failed: ExcludedFile[] = []
    let created = 0
    let existing = 0
    let done = 0
    let reason: unknown = null
    stopped.current = false
    setStopping(false)
    setFailures([])
    for (const file of ready) {
      if (stopped.current) break
      setProgress({ done, total: ready.length })
      setStatus(
        `${done + 1} / ${ready.length}　${file.relative}${
          mode === "ai" ? " を読み取っています…" : " を登録しています…"
        }`
      )
      try {
        const result = await api.importPdf(saved, file, method, schema?.text ?? null)
        if (result.created) created += 1
        else existing += 1
      } catch (error) {
        if (stops(error)) {
          reason = error
          break
        }
        failed.push({ relative: file.relative, reason: messageOf(error) })
      }
      done += 1
    }
    setProgress(null)
    if (reason && !done) {
      offer(candidates)
      throw reason
    }
    const rest = ready.slice(done)
    const message = [
      `新規 ${created}件`,
      `登録済み ${existing}件`,
      failed.length ? `失敗 ${failed.length}件` : "",
      rest.length ? `未処理 ${rest.length}件` : "",
    ]
      .filter(Boolean)
      .join("　")
    setStatus(message)
    setEntries([])
    setCandidates({ ready: rest, excluded: [] })
    setFailures(failed)
    if (created || existing) await onImported()
    if (reason) throw reason
    if (failed.length || rest.length) return
    onClose()
    toast(message + (existing ? "　登録済みの編集内容は保持しました。" : ""))
  }

  const blocked = !configured || !ready.length || (mode === "json" && (!json || ready.length !== 1))
  const action =
    mode === "ai"
      ? ready.length
        ? `${ready.length}件を送信して読み取る`
        : "送信して読み取る"
      : ready.length
        ? `${ready.length}件を取り込む`
        : "取り込む"

  return (
    <Modal
      title="PDFを取り込む"
      size="medium"
      task={task}
      onClose={onClose}
      footer={
        progress ? (
          <Button
            variant="outline"
            disabled={stopping || progress.done + 1 >= progress.total}
            onClick={() => {
              stopped.current = true
              setStopping(true)
            }}
          >
            {stopping ? "この1件が終わると止まります" : "残りを中止"}
          </Button>
        ) : (
          <>
            <Button variant="outline" disabled={busy} onClick={onClose}>
              キャンセル
            </Button>
            <Button disabled={busy || blocked} onClick={() => void run(submit)}>
              {action}
            </Button>
          </>
        )
      }
    >
      <SourceFolder
        path={folder}
        configured={configured}
        task={task}
        onPath={(path) => {
          setFolder(path)
          if (saved && path.trim() === saved && entries.length) {
            void run(() => match(saved, entries))
          } else {
            reset(entries.length ? "フォルダを設定すると選択済みのPDFを再照合します。" : "")
          }
        }}
        onSave={saveFolder}
      />

      <Tabs defaultValue="files" className="shrink-0 gap-3">
        <TabsList aria-label="PDFの選び方">
          <TabsTrigger value="files" disabled={busy}>
            ファイルを選ぶ
          </TabsTrigger>
          <TabsTrigger value="path" disabled={busy}>
            パスで指定
          </TabsTrigger>
        </TabsList>
        <TabsContent value="files">
          <DropZone
            disabled={busy}
            small={entries.length > 0}
            onFiles={(files) => void run(() => select(configured ? saved : "", files))}
          />
        </TabsContent>
        <TabsContent value="path" className="flex flex-col gap-2">
          <form
            className="flex items-end gap-2 max-sm:flex-wrap max-sm:justify-end"
            onSubmit={(event) => {
              event.preventDefault()
              if (busy || !configured) return
              void run(async () => {
                setEntries([])
                reset("PDFを確認しています…")
                try {
                  offer(sortOut((await api.listFiles(saved, location)).files))
                } catch (error) {
                  setStatus("")
                  throw error
                }
              })
            }}
          >
            <Field className="min-w-0 flex-1 gap-1.5 max-sm:basis-full">
              <FieldLabel htmlFor="source-location">PDFまたはフォルダのパス</FieldLabel>
              <Input
                id="source-location"
                aria-describedby="source-location-note"
                placeholder="例：2026-12/請求書.pdf"
                autoComplete="off"
                spellCheck={false}
                className="h-10"
                value={location}
                readOnly={busy}
                onChange={(event) => setLocation(event.target.value)}
              />
            </Field>
            <Button type="submit" variant="outline" size="lg" disabled={busy || !configured}>
              PDFを探す
            </Button>
          </form>
          <FieldDescription id="source-location-note" className="text-xs">
            {configured
              ? "相対パス・絶対パスに対応。空欄でフォルダ全体を検索します。"
              : "先に原本フォルダを設定してください。"}
          </FieldDescription>
        </TabsContent>
      </Tabs>

      {(status || problems.length > 0) && (
        <section aria-label="選択したPDF" className="flex shrink-0 flex-col gap-2">
          <div className="flex min-h-8 items-center gap-2">
            <p role="status" className="min-w-0 flex-1 text-[13px] font-semibold wrap-anywhere">
              {status}
            </p>
            {!busy && (entries.length > 0 || ready.length > 0 || problems.length > 0) && (
              <Button
                variant="ghost"
                size="sm"
                className="text-[13px] text-primary"
                onClick={() => {
                  setEntries([])
                  reset()
                }}
              >
                選択を解除
              </Button>
            )}
          </div>
          {progress && (
            <Progress
              aria-label="取り込みの進み具合"
              value={(100 * progress.done) / progress.total}
            />
          )}
          {(ready.length > 0 || problems.length > 0) && (
            <ItemGroup aria-label="照合結果" className="max-h-40 overflow-y-auto">
              {problems.map((file) => (
                <Item
                  key={`${file.relative} ${file.reason}`}
                  role="listitem"
                  variant="outline"
                  size="xs"
                >
                  <ItemContent className="min-w-0 wrap-anywhere">
                    <span className="text-destructive">
                      {file.relative}　{file.reason}
                    </span>
                  </ItemContent>
                </Item>
              ))}
              {ready.map((file) => (
                <Item key={file.path} role="listitem" variant="muted" size="xs">
                  <ItemContent className="min-w-0 wrap-anywhere" title={file.path}>
                    {file.relative}
                  </ItemContent>
                  {file.id != null && <Badge variant="outline">登録済み #{file.id}</Badge>}
                </Item>
              ))}
            </ItemGroup>
          )}
          {failures.length > 0 && (
            <p className="text-[13px] text-muted-foreground">
              ファイルを確認し、失敗したPDFを選び直してください。
            </p>
          )}
        </section>
      )}

      <FieldSet className="shrink-0 gap-3" disabled={busy}>
        <FieldLegend variant="label" id="import-method">
          登録方法
        </FieldLegend>
        <RadioGroup
          value={mode}
          disabled={busy}
          aria-labelledby="import-method"
          onValueChange={(value) => setMode(value as Mode)}
          className="flex flex-wrap gap-x-6 gap-y-3"
        >
          <Method value="manual" title="手入力" />
          <Method value="ai" title="AIで読み取る" />
          <Method value="json" title="JSONを読み込む" />
        </RadioGroup>
        {mode === "ai" && (
          <Notice tone="warning" live>
            全ページの画像と抽出ルール・スキーマを {provider} に送信し、下書きにします。
          </Notice>
        )}
        {mode === "json" && (
          <TextFilePicker
            label="抽出済みのJSON"
            note={
              ready.length === 1 ? "UTF-8のJSONファイル" : "PDFを1件だけ選択したときに使えます。"
            }
            file={json}
            disabled={busy}
            onFile={(file) => void run(async () => setJson(file && (await readText(file))))}
          />
        )}
      </FieldSet>

      <Collapsible className="shrink-0">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="group -ml-2.5 max-w-full">
            <ChevronDownIcon
              data-icon="inline-start"
              className="transition-transform group-data-[state=closed]:-rotate-90"
            />
            抽出項目の設定 {schema && <span className="truncate">{schema.name}</span>}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-2">
          <TextFilePicker
            label="独自のJSON Schema"
            note="標準の請求書項目に追加できます。"
            file={schema}
            disabled={busy}
            onFile={(file) => void run(async () => setSchema(file && (await readText(file))))}
          />
        </CollapsibleContent>
      </Collapsible>
    </Modal>
  )
}

async function readText(file: File): Promise<TextFile> {
  return { name: file.name, text: await readUtf8(file) }
}

interface DropZoneProps {
  disabled: boolean
  small: boolean
  onFiles: (files: PickedFile[] | Promise<PickedFile[]>) => void
}

function DropZone({ disabled, small, onFiles }: DropZoneProps) {
  const [hover, setHover] = useState(false)
  const files = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)

  const picker = {
    type: "file",
    multiple: true,
    className: "hidden",
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const picked = pickedFiles(event.target.files ?? [])
      // 同じファイルを選び直しても反応させる。
      event.target.value = ""
      if (picked.length) onFiles(picked)
    },
  }

  return (
    <Empty
      className={cn(
        "flex-none shrink-0 border px-3 py-5",
        small && "flex-row flex-wrap justify-center gap-x-4 gap-y-2.5 py-3",
        hover && "border-primary bg-success/60"
      )}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = disabled ? "none" : "copy"
        setHover(!disabled)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setHover(false)
        if (!disabled) onFiles(droppedFiles(event.dataTransfer))
      }}
    >
      <EmptyHeader>
        {!small && (
          <EmptyMedia variant="icon">
            <UploadIcon />
          </EmptyMedia>
        )}
        <EmptyTitle>PDFまたはフォルダをドロップ</EmptyTitle>
      </EmptyHeader>
      <EmptyContent className="w-auto">
        <ButtonGroup aria-label="ファイルの選択">
          <Button variant="outline" disabled={disabled} onClick={() => files.current?.click()}>
            PDFを選択
          </Button>
          <Button variant="outline" disabled={disabled} onClick={() => folder.current?.click()}>
            フォルダを選択
          </Button>
        </ButtonGroup>
      </EmptyContent>
      <Input
        ref={files}
        name="source_files"
        aria-label="取り込むPDF"
        accept="application/pdf,.pdf"
        {...picker}
      />
      <Input
        ref={folder}
        name="source_folder"
        aria-label="取り込むフォルダ"
        webkitdirectory=""
        {...picker}
      />
    </Empty>
  )
}

function Method({ value, title }: { value: Mode; title: string }) {
  const id = useId()
  return (
    <Field orientation="horizontal" className="w-auto gap-2">
      <RadioGroupItem id={id} value={value} />
      <FieldLabel htmlFor={id}>{title}</FieldLabel>
    </Field>
  )
}

interface TextFilePickerProps {
  label: string
  note: string
  file: TextFile | null
  disabled: boolean
  onFile: (file: File | null) => void
}

function TextFilePicker({ label, note, file, disabled, onFile }: TextFilePickerProps) {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <Item variant="outline" size="sm">
      <ItemContent className="min-w-0 basis-48 wrap-anywhere">
        <ItemTitle className="line-clamp-none">{file ? file.name : label}</ItemTitle>
        <ItemDescription className="line-clamp-none">{note}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => picker.current?.click()}
        >
          <FileJsonIcon data-icon="inline-start" />
          {file ? "選び直す" : "ファイルを選択"}
        </Button>
        {file && (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onFile(null)}>
            解除
          </Button>
        )}
      </ItemActions>
      <Input
        ref={picker}
        type="file"
        name={label}
        accept=".json,application/json"
        aria-label={label}
        className="hidden"
        onChange={(event) => {
          const chosen = event.target.files?.[0]
          event.target.value = ""
          if (chosen) onFile(chosen)
        }}
      />
    </Item>
  )
}
