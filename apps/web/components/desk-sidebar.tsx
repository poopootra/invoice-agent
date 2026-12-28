"use client"

import Link from "next/link"
import { useEffect, useRef } from "react"
import { FileTextIcon, HistoryIcon, SettingsIcon, UsersIcon } from "lucide-react"

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const ITEM =
  "h-9 ring-offset-sidebar focus-visible:ring-offset-2 data-active:bg-sidebar-primary data-active:text-sidebar-primary-foreground data-active:hover:bg-sidebar-primary data-active:hover:text-sidebar-primary-foreground"

interface DeskSidebarProps {
  /** 請求書の詳細ではなく、一覧を表示している。 */
  atList: boolean
  /** 請求先を読み込み済み。それまでは、登録がないものとして設定を開かせない。 */
  ready: boolean
  onList: () => void
  onCustomers: () => void
  onHistory: () => void
  onSettings: () => void
}

/** 画面の切り替えと、台帳全体の操作。詳細から開くものはダイアログにし、編集中の入力を残す。 */
export function DeskSidebar({
  atList,
  ready,
  onList,
  onCustomers,
  onHistory,
  onSettings,
}: DeskSidebarProps) {
  const { isMobile, setOpenMobile } = useSidebar()
  const pending = useRef<(() => void) | null>(null)

  /** 狭い画面では引き出しを閉じ終えてから進め、次に開くダイアログの操作位置を奪わない。 */
  function run(action: () => void) {
    if (!isMobile) return action()
    pending.current = action
    setOpenMobile(false)
  }

  // ブラウザの「戻る」で画面が替わる時は、引き出しも閉じる。
  useEffect(() => {
    const close = () => setOpenMobile(false)
    window.addEventListener("popstate", close)
    return () => window.removeEventListener("popstate", close)
  }, [setOpenMobile])

  const actions = [
    ["顧客マスター", UsersIcon, onCustomers, !ready],
    ["出力履歴", HistoryIcon, onHistory, false],
    ["設定", SettingsIcon, onSettings, !ready],
  ] as const

  return (
    <Sidebar
      collapsible="icon"
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        document.querySelector<HTMLElement>('[data-sidebar="trigger"]')?.focus()
        const action = pending.current
        pending.current = null
        action?.()
      }}
    >
      <SidebarHeader>
        <div className="flex h-10 items-center gap-2.5 overflow-hidden px-1">
          {/* eslint-disable-next-line @next/next/no-img-element -- ローカル配信するSVG。 */}
          <img src="/icon.svg" alt="" width={24} height={24} className="size-6 shrink-0" />
          <span className="truncate text-base font-semibold group-data-[collapsible=icon]:hidden">
            請求書デスク
          </span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="メニュー">
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    isActive={atList}
                    tooltip="請求書一覧"
                    className={ITEM}
                  >
                    <Link
                      href="/"
                      prefetch={false}
                      aria-current={atList ? "page" : undefined}
                      onClick={(event) => {
                        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                        event.preventDefault()
                        run(onList)
                      }}
                    >
                      <FileTextIcon aria-hidden="true" />
                      <span>請求書一覧</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {actions.map(([label, Icon, action, disabled]) => (
                  <SidebarMenuItem key={label}>
                    <SidebarMenuButton
                      type="button"
                      tooltip={label}
                      disabled={disabled}
                      className={ITEM}
                      onClick={() => run(action)}
                    >
                      <Icon aria-hidden="true" />
                      <span>{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </nav>
      </SidebarContent>
    </Sidebar>
  )
}

/** 見出しの左に置く、メニューの開閉ボタン。 */
export function MenuTrigger() {
  const { isMobile, open, openMobile } = useSidebar()
  const expanded = isMobile ? openMobile : open
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <SidebarTrigger
          type="button"
          size="icon"
          aria-expanded={expanded}
          className="-ml-2 shrink-0 aria-expanded:not-hover:bg-transparent"
        />
      </TooltipTrigger>
      <TooltipContent>メニューを{expanded ? "閉じる" : "開く"}</TooltipContent>
    </Tooltip>
  )
}
