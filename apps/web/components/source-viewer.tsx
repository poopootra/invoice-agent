"use client"

import { useEffect, useRef, useState } from "react"
import type { Invoice } from "@invoice/schemas"
import { ChevronLeftIcon, ChevronRightIcon, MinusIcon, PlusIcon, ScanIcon } from "lucide-react"

import { IconButton } from "@/components/icon-button"
import { Notice } from "@/components/notice"
import { Button } from "@/components/ui/button"
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group"
import { Spinner } from "@/components/ui/spinner"
import { Toggle } from "@/components/ui/toggle"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { pageUrl } from "@/lib/api"
import { cn } from "@/lib/utils"

const MIN_ZOOM = 50
const MAX_ZOOM = 300
const SCALE_KEY = "invoice.pdf.scale"
/** これより小さい動きは、クリックの手ぶれとして扱う（px）。 */
const DRAG_START = 4

function savedScale(): "fit" | number {
  try {
    const value = window.sessionStorage.getItem(SCALE_KEY)
    if (value === "fit") return value
    const percent = Number(value)
    if (percent >= MIN_ZOOM && percent <= MAX_ZOOM) return percent
  } catch {
    // ストレージが使えない環境では幅に合わせる。
  }
  return 100
}

/** 原本をつかんで動かす。指での操作は、ブラウザのスクロールと拡大に任せる。 */
function useGrab() {
  const start = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null)
  const moved = useRef(false)
  const [grabbing, setGrabbing] = useState(false)

  function stop() {
    start.current = null
    setGrabbing(false)
  }

  return {
    grabbing,
    handlers: {
      onPointerDown(event: React.PointerEvent<HTMLElement>) {
        moved.current = false
        if (event.pointerType === "touch" || event.button !== 0) return
        const { scrollLeft: left, scrollTop: top } = event.currentTarget
        start.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top }
      },
      onPointerMove(event: React.PointerEvent<HTMLElement>) {
        const from = start.current
        if (from?.id !== event.pointerId) return
        // スクロールバーの操作などでは、ボタンを離した知らせが届かないことがある。
        if (!(event.buttons & 1)) return stop()
        const x = event.clientX - from.x
        const y = event.clientY - from.y
        if (!moved.current) {
          if (Math.hypot(x, y) < DRAG_START) return
          moved.current = true
          setGrabbing(true)
          // 枠の外まで動かしても、離すまで続ける。
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        event.currentTarget.scrollLeft = from.left - x
        event.currentTarget.scrollTop = from.top - y
      },
      onPointerUp: stop,
      onPointerCancel: stop,
      onLostPointerCapture: stop,
      onClickCapture(event: React.MouseEvent) {
        // 動かし終えた時のクリックで、倍率を変えない。
        if (moved.current) event.stopPropagation()
        moved.current = false
      },
    },
  }
}

interface SourceViewerProps {
  invoice: Pick<Invoice, "id" | "filename" | "pages" | "source_error">
  page: number
  onPage: (page: number) => void
  ref?: React.Ref<HTMLElement>
}

export function SourceViewer({ invoice, page, onPage, ref }: SourceViewerProps) {
  const [scale, setScale] = useState(savedScale)
  const [measured, setMeasured] = useState(100)
  const fit = scale === "fit"
  const zoom = fit ? measured : scale
  const canvas = useRef<HTMLDivElement>(null)
  const { grabbing, handlers } = useGrab()
  const failed = invoice.source_error !== null

  function change(next: "fit" | number) {
    const value = next === "fit" ? "fit" : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))
    setScale(value)
    try {
      window.sessionStorage.setItem(SCALE_KEY, String(value))
    } catch {
      // タブに保存できなくても、開いている原本の倍率変更は有効。
    }
  }

  function turn(next: number) {
    onPage(next)
    canvas.current?.scrollTo?.(0, 0)
  }

  return (
    <section
      ref={ref}
      aria-label="原本"
      // 境界を動かすと広い画面でもこの枠が狭くなる。上の操作は、画面ではなく枠の幅に合わせて詰める。
      className="@container flex h-full min-h-0 min-w-0 flex-col bg-canvas stacked:h-[50dvh] stacked:min-h-72"
    >
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b bg-surface px-(--gutter) @max-[430px]:px-3 @max-[320px]:px-1.5">
        <strong className={cn("text-sm font-medium", invoice.pages > 1 && "@max-[420px]:hidden")}>
          原本
        </strong>
        {invoice.pages > 1 && (
          <ButtonGroup aria-label="ページ送り">
            <IconButton
              variant="outline"
              size="icon-sm"
              label="前ページ"
              disabled={page <= 1}
              onClick={() => turn(page - 1)}
            >
              <ChevronLeftIcon />
            </IconButton>
            <ButtonGroupText role="status" className="whitespace-nowrap @max-[350px]:px-1">
              <span aria-hidden="true">
                {page} / {invoice.pages}
              </span>
              <span className="sr-only">
                {invoice.pages}ページ中の{page}ページ目
              </span>
            </ButtonGroupText>
            <IconButton
              variant="outline"
              size="icon-sm"
              label="次ページ"
              disabled={page >= invoice.pages}
              onClick={() => turn(page + 1)}
            >
              <ChevronRightIcon />
            </IconButton>
          </ButtonGroup>
        )}
        <div className="flex items-center gap-2 @max-[350px]:gap-1">
          <ButtonGroup aria-label="表示倍率">
            <IconButton
              variant="outline"
              size="icon-sm"
              label="縮小"
              disabled={failed || zoom <= MIN_ZOOM}
              onClick={() => change(zoom - 25)}
            >
              <MinusIcon />
            </IconButton>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-w-14 px-1"
                  aria-label={`表示倍率 ${zoom}%。幅に合わせる`}
                  disabled={failed}
                  onClick={() => change(100)}
                >
                  {failed ? "—" : `${zoom}%`}
                </Button>
              </TooltipTrigger>
              <TooltipContent>幅に合わせる</TooltipContent>
            </Tooltip>
            <IconButton
              variant="outline"
              size="icon-sm"
              label="拡大"
              disabled={failed || zoom >= MAX_ZOOM}
              onClick={() => change(zoom + 25)}
            >
              <PlusIcon />
            </IconButton>
          </ButtonGroup>
          <Tooltip>
            <TooltipTrigger asChild>
              <Toggle
                size="sm"
                variant="outline"
                aria-label="ページ全体を表示"
                pressed={fit && !failed}
                disabled={failed}
                onPressedChange={(pressed) => change(pressed ? "fit" : 100)}
              >
                <ScanIcon />
              </Toggle>
            </TooltipTrigger>
            <TooltipContent>{fit ? "幅に合わせる" : "ページ全体を表示"}</TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div
        ref={canvas}
        tabIndex={0}
        role="region"
        aria-label="請求書ページ"
        {...(failed ? {} : handlers)}
        className={cn(
          // 灰色の上では、標準の緑の枠は3:1に届かない。
          "min-h-0 flex-1 overflow-auto overscroll-contain p-[clamp(12px,1.35vw,26px)] outline-none [--ring:var(--primary)] focus-visible:ring-3 focus-visible:ring-inset stacked:overscroll-auto",
          !failed && !fit && "cursor-grab",
          grabbing && "cursor-grabbing select-none"
        )}
      >
        {invoice.source_error ? (
          <Notice tone="warning" live>
            {invoice.source_error}
          </Notice>
        ) : (
          <Paper
            // ページが変わったら、前のページの画像を残さず読み込み中に戻す。
            key={page}
            src={pageUrl(invoice.id, page)}
            alt={`${invoice.filename} の ${page} ページ目`}
            zoom={zoom}
            fit={fit}
            onMeasure={setMeasured}
            onToggle={() => change(!fit && zoom > 100 ? 100 : 175)}
          />
        )}
      </div>
    </section>
  )
}

interface PaperProps {
  src: string
  alt: string
  zoom: number
  fit: boolean
  onMeasure: (zoom: number) => void
  onToggle: () => void
}

function Paper({ src, alt, zoom, fit, onMeasure, onToggle }: PaperProps) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading")
  const image = useRef<HTMLImageElement>(null)

  // 全体表示の倍率は枠の大きさで決まる。続けて拡大・縮小できるよう、実際の倍率を戻す。
  useEffect(() => {
    const frame = image.current?.parentElement
    if (!fit || state !== "ready" || !frame) return
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(frame)
      const inner =
        frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const shown = image.current?.getBoundingClientRect().width ?? 0
      if (inner > 0 && shown > 0) onMeasure(Math.round((100 * shown) / inner))
    })
    observer.observe(frame)
    return () => observer.disconnect()
  }, [fit, state, onMeasure])

  return (
    <>
      {state === "loading" && (
        <p
          role="status"
          className="flex items-center justify-center gap-2 pt-8 text-[13px] text-muted-foreground"
        >
          <Spinner role="presentation" aria-hidden="true" />
          原本を表示しています…
        </p>
      )}
      {state === "failed" && (
        <Notice tone="warning" live>
          原本を表示できません。PDFの移動や内容の変更がないか確認し、同じ原本を再指定してください。
        </Notice>
      )}
      {/* 表示のたびに原本から描画するAPIの画像。書き出し時に最適化できない。 */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={image}
        src={src}
        alt={alt}
        draggable={false}
        onLoad={() => setState("ready")}
        onError={() => setState("failed")}
        onClick={onToggle}
        style={fit ? undefined : { width: `${zoom}%` }}
        className={cn(
          "mx-auto block h-auto max-w-none shadow-[0_2px_10px_rgb(0_0_0/10%),0_1px_2px_rgb(0_0_0/9%)]",
          // 全体を表示している間は動かす余地がなく、クリックで拡大する。
          fit && "max-h-full w-auto max-w-full cursor-zoom-in",
          state !== "ready" && "hidden"
        )}
      />
    </>
  )
}
