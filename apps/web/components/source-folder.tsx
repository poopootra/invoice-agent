"use client"

import { useRef, useState } from "react"
import type { FolderListing } from "@invoice/schemas"
import { ChevronDownIcon, FolderIcon, FolderOpenIcon } from "lucide-react"

import type { Task } from "@/components/task"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ItemGroup, Item } from "@/components/ui/item"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { api } from "@/lib/api"

interface SourceFolderProps {
  path: string
  /** 台帳に設定済みのフォルダと、入力欄の値が同じか。 */
  configured: boolean
  task: Task
  onPath: (path: string) => void
  onSave: (path: string) => Promise<void>
}

/** 原本フォルダの設定。ブラウザは絶対パスを取得できないため、サーバー側のフォルダから選ぶ。 */
export function SourceFolder({ path, configured, task, onPath, onSave }: SourceFolderProps) {
  const [editing, setEditing] = useState(false)
  const changeButton = useRef<HTMLButtonElement>(null)
  const [listing, setListing] = useState<FolderListing | null>(null)
  const browseButton = useRef<HTMLButtonElement>(null)
  const location = useRef<HTMLElement>(null)
  const { busy, run } = task

  const browse = (folder: string) =>
    run(async () => {
      setListing(await api.browse(folder))
      location.current?.focus()
    })
  const save = (folder: string) =>
    run(async () => {
      await onSave(folder)
      setListing(null)
      setEditing(false)
      requestAnimationFrame(() => changeButton.current?.focus())
    })

  return (
    <Collapsible
      className="shrink-0"
      open={!configured || editing}
      onOpenChange={(open) => {
        setEditing(open)
        if (!open) setListing(null)
      }}
    >
      {configured && (
        <CollapsibleTrigger asChild>
          <Button
            ref={changeButton}
            variant="ghost"
            size="sm"
            disabled={busy}
            title={path}
            aria-label={`原本フォルダを変更 ${path}`}
            className="group -ml-2.5 max-w-full text-muted-foreground"
          >
            <FolderIcon data-icon="inline-start" />
            原本フォルダ
            <span className="truncate text-foreground">
              {path.split(/[\\/]/).filter(Boolean).at(-1) ?? path}
            </span>
            <ChevronDownIcon
              data-icon="inline-end"
              className="group-data-[state=open]:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
      )}
      <CollapsibleContent className="flex flex-col gap-2 data-[state=closed]:hidden">
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (path.trim() && !configured) void save(path)
          }}
        >
          <Field className="min-w-0 flex-1 gap-1.5">
            <FieldLabel htmlFor="source-folder">原本フォルダ</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="source-folder"
                aria-describedby="source-folder-note"
                placeholder="このPC上の絶対パスを入力"
                autoComplete="off"
                spellCheck={false}
                className="text-ellipsis"
                value={path}
                readOnly={busy}
                onChange={(event) => {
                  setListing(null)
                  onPath(event.target.value)
                }}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  ref={browseButton}
                  size="sm"
                  disabled={busy}
                  onClick={() => void browse(path.trim())}
                >
                  <FolderIcon data-icon="inline-start" />
                  参照…
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </Field>
          {!configured && (
            <Button type="submit" variant="outline" disabled={busy || !path.trim()}>
              設定
            </Button>
          )}
        </form>
        <FieldDescription id="source-folder-note" className="text-xs">
          PDFの保管場所を指定してください。原本はコピーしません。
        </FieldDescription>
        {listing && (
          <section
            aria-label="原本フォルダを選択"
            className="flex flex-col gap-2 rounded-md border bg-surface/60 px-3.5 py-2.5 text-[13px] max-2xs:px-2"
          >
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="text-primary"
                disabled={busy}
                onClick={() => void browse("")}
              >
                ホーム
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-primary"
                disabled={busy || !listing.parent}
                onClick={() => void browse(listing.parent ?? "")}
              >
                ひとつ上へ
              </Button>
            </div>
            <strong
              ref={location}
              tabIndex={-1}
              className="font-semibold wrap-anywhere outline-none"
            >
              {listing.folder}
            </strong>
            <ItemGroup className="grid max-h-44 grid-cols-[repeat(auto-fill,minmax(min(205px,100%),1fr))] gap-1 overflow-auto border-y py-2 max-sm:max-h-36">
              {listing.children.map((child) => (
                <Item key={child.path} role="listitem" className="min-w-0 p-0">
                  <Button
                    variant="ghost"
                    title={child.name}
                    disabled={busy}
                    className="h-auto min-h-9 w-full justify-start bg-background text-left text-[13px] font-medium wrap-anywhere whitespace-normal"
                    onClick={() => void browse(child.path)}
                  >
                    <FolderIcon data-icon="inline-start" className="text-primary" />
                    {child.name}
                  </Button>
                </Item>
              ))}
              {!listing.children.length && (
                <Item role="listitem" className="py-1 text-muted-foreground">
                  下位フォルダはありません。
                </Item>
              )}
            </ItemGroup>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setListing(null)
                  browseButton.current?.focus()
                }}
              >
                閉じる
              </Button>
              <Button
                size="sm"
                disabled={busy || !listing.parent}
                onClick={() => void save(listing.folder)}
              >
                <FolderOpenIcon data-icon="inline-start" />
                このフォルダを設定
              </Button>
            </div>
          </section>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
