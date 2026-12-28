import { useState } from "react"
import type { Spec } from "@invoice/schemas"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, onTestFinished, test, vi } from "vitest"

import { ConfirmProvider } from "@/components/confirm"
import { LineItems } from "@/components/line-items"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { Row } from "@/lib/schema"

const itemFields: [string, Spec][] = [
  ["description", { type: ["string", "null"], title: "品目・内容" }],
  ["period", { type: ["string", "null"], title: "利用日・対象期間" }],
  ["amount", { type: ["integer", "null"], title: "金額" }],
  ["page", { type: ["integer", "null"], title: "ページ" }],
]
// 標準スキーマの明細。
const standardFields: [string, Spec][] = [
  ...itemFields.slice(0, 2),
  ["quantity", { type: ["number", "null"], title: "数量" }],
  ["unit_price", { type: ["number", "null"], title: "単価" }],
  ["amount", { type: ["integer", "null"], title: "金額" }],
  ["tax_included", { type: ["boolean", "null"], title: "税区分" }],
  ["tax_rate", { type: ["integer", "null"], title: "税率（%）" }],
  ["page", { type: ["integer", "null"], title: "ページ" }],
]
const taxFields: [string, Spec][] = [
  ["rate", { type: ["number", "null"], title: "税率" }],
  ["base", { type: ["integer", "null"], title: "対象額" }],
  ["tax", { type: ["integer", "null"], title: "消費税" }],
]

function showGrid({
  title = "請求明細",
  fields = itemFields,
  initialRows = [{ description: "交通費", period: "11月", amount: 0, page: 2 }],
  pages = 2,
  readOnly = false,
}: {
  title?: string
  fields?: [string, Spec][]
  initialRows?: Row[]
  pages?: number
  readOnly?: boolean
} = {}) {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const onShowPage = vi.fn()
  const onSubmit = vi.fn()
  function Form() {
    const [rows, setRows] = useState(initialRows)
    return (
      <ConfirmProvider>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            onSubmit()
          }}
        >
          <LineItems
            title={title}
            fields={fields}
            rows={rows}
            pages={pages}
            readOnly={readOnly}
            onChange={(next) => {
              setRows(next)
              onChange(next)
            }}
            onShowPage={onShowPage}
          />
          <button type="submit">保存</button>
        </form>
      </ConfirmProvider>
    )
  }
  render(
    <TooltipProvider>
      <Form />
    </TooltipProvider>
  )
  const grid = within(screen.getByRole("grid", { name: title }))
  const cell = (label: string, row = 1) =>
    grid.getByRole("gridcell", { name: new RegExp(`${title} ${row}行目 ${label}`) })
  return { user, grid, cell, onChange, onShowPage, onSubmit }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/**
 * jsdomが行わない配置のうち、行の高さ、縦のスクロール、描画後に届く高さの通知だけを再現する。
 * 返す関数は、固定した見出しに隠れず、行の全体が枠の中に見えているかを答える。
 */
function simulateLayout(rowHeight: (index: number) => number) {
  const viewport = 468
  const header = 49
  const heightOf = (element: Element) => {
    const { slot, index } = (element as HTMLElement).dataset
    if (slot === "data-grid-row") return rowHeight(Number(index))
    if (slot === "data-grid-header") return header
    return slot === "data-grid" ? viewport : 0
  }
  const scrollHeightOf = (element: Element) => {
    const body = element.querySelector<HTMLElement>('[data-slot="data-grid-body"]')
    return header + parseFloat(body?.style.height || "0")
  }
  const positions = new WeakMap<Element, number>()
  const scroll = (element: Element, top: number) => {
    const next = Math.max(0, Math.min(top, scrollHeightOf(element) - viewport))
    if (next === (positions.get(element) ?? 0)) return
    positions.set(element, next)
    requestAnimationFrame(() => element.dispatchEvent(new Event("scroll")))
  }
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement
  ) {
    return heightOf(this)
  })
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return heightOf(this)
  })
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return scrollHeightOf(this)
  })
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return positions.get(this) ?? 0
  })
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = [{ blockSize: heightOf(target), inlineSize: 0 }]
        const entry = { target, borderBoxSize: size } as unknown as ResizeObserverEntry
        requestAnimationFrame(() => this.callback([entry], this as unknown as ResizeObserver))
      }
      unobserve() {}
      disconnect() {}
    }
  )
  const rowOf = (element: Element | null) =>
    element?.closest<HTMLElement>('[data-slot="data-grid-row"]')
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    const row = rowOf(this)
    const grid = this.closest('[role="grid"]')
    if (!row || !grid) return
    const top = parseFloat(row.style.top)
    const bottom = top + heightOf(row) + header - viewport
    if (top < grid.scrollTop) scroll(grid, top)
    else if (bottom > grid.scrollTop) scroll(grid, bottom)
  })
  // jsdomの要素には scrollTo がないため、このテストの間だけ加える。
  Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
    if (typeof options === "object") scroll(this, options.top ?? 0)
  } as Element["scrollTo"]
  onTestFinished(() => void Reflect.deleteProperty(Element.prototype, "scrollTo"))

  return (element: Element | null) => {
    const row = rowOf(element)
    const grid = element?.closest('[role="grid"]')
    if (!row || !grid) return false
    const top = parseFloat(row.style.top) - grid.scrollTop
    return top >= 0 && top + heightOf(row) <= viewport - header
  }
}

/** 描画、高さの通知、スクロールの合わせ直しが落ち着くまで進める。 */
async function settle() {
  await act(async () => {
    for (let frame = 0; frame < 12; frame++) await new Promise(requestAnimationFrame)
  })
}

test("高さの違う300行でも、末尾への移動と行の追加でフォーカスを画面内に保つ", async () => {
  const isInView = simulateLayout((index) => (index % 11 === 10 ? 387 : 41))
  const { user, cell } = showGrid({
    initialRows: Array.from({ length: 300 }, (_, index) => ({
      description: index % 11 === 10 ? "長い品目名".repeat(24) : `品目${index + 1}`,
      period: null,
      amount: 100,
      page: 1,
    })),
  })
  await user.click(cell("金額"))
  await user.keyboard("{Control>}{End}{/Control}")
  await settle()
  expect(document.activeElement).toHaveAccessibleName("請求明細 300行目 金額 100")
  expect(isInView(document.activeElement)).toBe(true)

  for (const key of ["{PageUp}", "{ArrowUp}", "{Control>}{Home}{/Control}", "{PageDown}"]) {
    await user.keyboard(key)
    await settle()
    expect(isInView(document.activeElement)).toBe(true)
  }
  expect(document.activeElement).toHaveAccessibleName("請求明細 11行目 品目・内容")

  await user.click(screen.getByRole("button", { name: "請求明細の行を追加" }))
  await settle()
  expect(document.activeElement).toHaveAccessibleName("請求明細 301行目 品目・内容")
  expect(isInView(document.activeElement)).toBe(true)
})

test("キーボードで列を移動し、全角数字と0円、記載なしを区別して保存する", async () => {
  const { user, cell, onChange } = showGrid({
    title: "税率別内訳",
    fields: taxFields,
    initialRows: [{ rate: 0.1, base: null, tax: 0 }],
  })
  expect(cell("対象額")).toHaveTextContent("—")
  expect(cell("消費税")).toHaveTextContent("0")
  await user.click(cell("税率"))
  await user.keyboard("{ArrowRight}{Enter}")
  const editor = screen.getByRole("textbox", { name: "税率別内訳 1行目 対象額" })
  expect(editor).toHaveFocus()
  await user.type(editor, "１，２５０")
  await user.keyboard("{Tab}")
  expect(onChange).toHaveBeenLastCalledWith([{ rate: 0.1, base: 1250, tax: 0 }])
  expect(cell("消費税")).toHaveFocus()
  await user.keyboard("{Enter}")
  await user.clear(screen.getByRole("textbox", { name: "税率別内訳 1行目 消費税" }))
  await user.keyboard("{Enter}")
  expect(onChange).toHaveBeenLastCalledWith([{ rate: 0.1, base: 1250, tax: null }])
})

test("数値の誤りは保存を止め、Escapeで値を戻せる", async () => {
  const { user, cell, onChange, onSubmit } = showGrid()
  await user.dblClick(cell("金額"))
  const editor = screen.getByRole("textbox", { name: "請求明細 1行目 金額" })
  await user.clear(editor)
  await user.type(editor, "２．５")
  await user.click(screen.getByRole("button", { name: "保存" }))
  expect(editor).toBeInvalid()
  expect(onChange).not.toHaveBeenCalled()
  expect(onSubmit).not.toHaveBeenCalled()
  editor.focus()
  await user.keyboard("{Escape}")
  expect(cell("金額")).toHaveTextContent("0")
  expect(cell("金額")).toHaveFocus()
  await user.click(screen.getByRole("button", { name: "保存" }))
  expect(onSubmit).toHaveBeenCalledTimes(1)
})

test("品目・期間と原本リンクを使え、追加した空行を編集してから確認付きで削除できる", async () => {
  const { user, grid, cell, onChange, onShowPage } = showGrid()
  expect(cell("品目・内容")).toHaveTextContent("交通費")
  expect(cell("利用日・対象期間")).toHaveTextContent("11月")
  await user.click(grid.getByRole("button", { name: "請求明細 1行目 原本 2ページを表示" }))
  expect(onShowPage).toHaveBeenCalledWith(2)
  await user.click(screen.getByRole("button", { name: "請求明細の行を追加" }))
  const description = screen.getByRole("textbox", { name: "請求明細 2行目 品目・内容" })
  expect(description).toHaveFocus()
  await user.type(description, "立替経費")
  await user.click(grid.getByRole("button", { name: "請求明細 2行目 削除" }))
  const confirmation = await screen.findByRole("alertdialog")
  await user.click(within(confirmation).getByRole("button", { name: "削除" }))
  expect(onChange).toHaveBeenLastCalledWith([
    { description: "交通費", period: "11月", amount: 0, page: 2 },
  ])
})

test("閲覧専用では値と原本リンクが表示され、編集や行操作はできない", async () => {
  const { user, cell, grid, onChange, onShowPage } = showGrid({ readOnly: true })
  expect(cell("金額")).toHaveAttribute("aria-readonly", "true")
  await user.dblClick(cell("金額"))
  await user.keyboard("{Enter}")
  expect(grid.queryByRole("textbox")).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: /行を追加|削除/ })).not.toBeInTheDocument()
  await user.click(grid.getByRole("button", { name: "請求明細 1行目 原本 2ページを表示" }))
  expect(onShowPage).toHaveBeenCalledWith(2)
  expect(onChange).not.toHaveBeenCalled()
})

test("日本語の変換に使うEnterとEscapeでは、確定も取消もしない", async () => {
  const { user, cell, onChange, onSubmit } = showGrid()
  await user.click(cell("品目・内容"))
  // 変換を最初の文字から始められるよう、選んだ時点で入力欄がフォーカスを持つ。
  const editor = screen.getByRole("textbox", { name: "請求明細 1行目 品目・内容" })
  expect(editor).toHaveFocus()
  await user.keyboard("宿泊費")
  fireEvent.keyDown(editor, { key: "Enter", isComposing: true })
  fireEvent.keyDown(editor, { key: "Escape", isComposing: true })
  // Safariは変換を確定した後に、変換中の印がないEnterを送る。
  fireEvent.keyDown(editor, { key: "Enter", keyCode: 229 })
  expect(editor).toHaveFocus()
  expect(editor).toHaveValue("宿泊費")
  expect(onChange).not.toHaveBeenCalled()

  await user.keyboard("{Shift>}{Enter}{/Shift}2泊{Enter}")
  expect(onChange).toHaveBeenLastCalledWith([
    { description: "宿泊費\n2泊", period: "11月", amount: 0, page: 2 },
  ])
  expect(onSubmit).not.toHaveBeenCalled()
})

test("値にできない入力がある間は、ほかのセルへの移動も行の追加もできない", async () => {
  const { user, cell, onChange } = showGrid()
  await user.click(cell("金額"))
  await user.keyboard("12円{Enter}")
  const editor = screen.getByRole("textbox", { name: "請求明細 1行目 金額" })
  expect(editor).toHaveFocus()
  expect(editor).toHaveAccessibleDescription("1行目 金額：整数で入力してください。")
  await user.keyboard("{Tab}")
  expect(editor).toHaveFocus()
  await user.click(cell("利用日・対象期間"))
  expect(editor).toHaveFocus()
  await user.click(screen.getByRole("button", { name: "請求明細の行を追加" }))
  expect(editor).toHaveFocus()
  expect(editor).toHaveValue("12円")
  expect(onChange).not.toHaveBeenCalled()

  await user.keyboard("{Backspace}{Enter}")
  expect(onChange).toHaveBeenLastCalledWith([
    { description: "交通費", period: "11月", amount: 12, page: 2 },
  ])
  expect(screen.queryByText(/整数で入力してください。/)).not.toBeInTheDocument()
})

test("税区分を選んで変えられ、どの入力欄にも重ならないidがある", async () => {
  const row = { description: "保守", period: null, quantity: 1, unit_price: 100, amount: 100 }
  const { user, cell, onChange } = showGrid({
    fields: standardFields,
    initialRows: [
      { ...row, tax_included: false, tax_rate: 10, page: 1 },
      { ...row, tax_included: null, tax_rate: null, page: 1 },
    ],
    pages: 1,
  })
  expect(cell("税区分")).toHaveAccessibleName("請求明細 1行目 税区分 税抜")
  await user.selectOptions(screen.getByRole("combobox", { name: "請求明細 2行目 税区分" }), "税込")
  expect(onChange).toHaveBeenLastCalledWith([
    expect.objectContaining({ tax_included: false }),
    expect.objectContaining({ tax_included: true }),
  ])

  await user.dblClick(cell("金額"))
  const controls = [...document.querySelectorAll("input, select, textarea")]
  expect(controls).toHaveLength(3)
  expect(new Set(controls.map(({ id }) => id)).size).toBe(3)
  // 基本情報の「消費税」などを名前で探すときに、表の入力欄を拾わせない。
  for (const [name] of standardFields) {
    expect(document.querySelector("form")?.elements.namedItem(name)).toBeNull()
  }
})

test("独自スキーマの選択肢・日付・JSONを、型に合わせて編集する", async () => {
  const { user, cell, onChange } = showGrid({
    fields: [
      ["category", { type: ["string", "null"], enum: ["旅費", "外注費", null], title: "区分" }],
      ["due_on", { type: ["string", "null"], title: "期限" }],
      ["detail", { type: ["object", "null"], title: "内訳" }],
    ],
    initialRows: [{ category: null, due_on: "2026-11-30", detail: null }],
  })
  await user.selectOptions(screen.getByRole("combobox"), "外注費")
  expect(cell("期限")).toHaveTextContent("2026/11/30")
  await user.click(cell("期限"))
  await user.keyboard("2026/2/30{Enter}")
  expect(screen.getByText(/実在する日付を入力してください。/)).toBeInTheDocument()
  await user.keyboard("{Backspace}{Backspace}28{Enter}")
  await user.click(cell("内訳"))
  await user.keyboard('{{"件数": 2{Enter}')
  expect(screen.getByText("1行目 内訳：JSONの記述を確認してください。")).toBeInTheDocument()
  await user.keyboard("}{Enter}")
  expect(onChange).toHaveBeenLastCalledWith([
    { category: "外注費", due_on: "2026-02-28", detail: { 件数: 2 } },
  ])
})

test("行の削除を取り消せ、削除した後は続きを操作できる場所へ移る", async () => {
  const { user, grid, onChange } = showGrid({
    initialRows: [
      { description: "交通費", period: null, amount: 100, page: 1 },
      { description: "宿泊費", period: null, amount: 200, page: 1 },
    ],
  })
  const remove = async (answer: string) => {
    await user.click(grid.getByRole("button", { name: "請求明細 1行目 削除" }))
    const confirmation = within(await screen.findByRole("alertdialog"))
    await user.click(confirmation.getByRole("button", { name: answer }))
    await settle()
  }
  await remove("キャンセル")
  expect(onChange).not.toHaveBeenCalled()
  expect(grid.getByRole("button", { name: "請求明細 1行目 削除" })).toHaveFocus()

  await remove("削除")
  expect(onChange).toHaveBeenLastCalledWith([
    { description: "宿泊費", period: null, amount: 200, page: 1 },
  ])
  expect(grid.getByRole("button", { name: "請求明細 1行目 削除" })).toHaveFocus()

  await remove("削除")
  expect(onChange).toHaveBeenLastCalledWith([])
  expect(grid.getByText("記載なし")).toBeInTheDocument()
  expect(screen.getByRole("button", { name: "請求明細の行を追加" })).toHaveFocus()
})

test("Tabで入力の順に進み、表の端から外へ出られる", async () => {
  const { user, cell } = showGrid()
  const add = screen.getByRole("button", { name: "請求明細の行を追加" })
  await user.click(cell("利用日・対象期間"))
  await user.keyboard("{Shift>}{Tab}{/Shift}")
  expect(cell("品目・内容")).toContainElement(document.activeElement as HTMLElement)
  await user.keyboard("{Shift>}{Tab}{/Shift}")
  expect(add).toHaveFocus()
  await user.keyboard("{Tab}{Tab}{Tab}")
  expect(cell("ページ")).toHaveFocus()
  // 原本リンクと操作のボタンは矢印キーで選び、Tabでは止まらない。
  await user.keyboard("{Tab}")
  expect(cell("金額")).toHaveFocus()
  await user.keyboard("{Tab}")
  expect(screen.getByRole("button", { name: "保存" })).toHaveFocus()
})

test("右端に固定した金額へ移るときは、見えているほかの列を横へ動かさない", async () => {
  const style = document.head.appendChild(document.createElement("style"))
  style.textContent = ".sticky { position: sticky }"
  onTestFinished(() => style.remove())
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView")
  const { user, cell } = showGrid()
  await user.click(cell("品目・内容"))
  await user.keyboard("{End}")
  expect(cell("金額")).toHaveFocus()
  // 表の幅いっぱいの行を対象にすると、縦だけを合わせる。
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(cell("金額").parentElement)
  await user.keyboard("{Home}")
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(cell("品目・内容"))
})

test("選んだセルの値をコピーし、別のセルへ貼り付けられる。消してもEscapeで戻せる", async () => {
  const { user, cell, onChange } = showGrid({
    title: "税率別内訳",
    fields: taxFields,
    initialRows: [{ rate: 10, base: 12000, tax: null }],
  })
  await user.click(cell("対象額"))
  await user.keyboard("{Control>}c{/Control}")
  expect(await navigator.clipboard.readText()).toBe("12,000")
  await user.keyboard("{ArrowRight}{Control>}v{/Control}")
  await user.paste()
  await user.keyboard("{Enter}")
  expect(onChange).toHaveBeenLastCalledWith([{ rate: 10, base: 12000, tax: 12000 }])

  await user.keyboard("{Delete}{Escape}")
  expect(cell("消費税")).toHaveTextContent("12,000")
  await user.keyboard("{Delete}{Enter}")
  expect(onChange).toHaveBeenLastCalledWith([{ rate: 10, base: 12000, tax: null }])
})

test("標準の1ページの明細は、画面を原本と半分に分けた幅に全列が収まる", () => {
  const widthOf = (amount: number) => {
    const { cell } = showGrid({
      title: `明細${amount}`,
      fields: standardFields,
      initialRows: [
        {
          description: "システム保守",
          period: "2026年11月",
          quantity: 1,
          unit_price: amount,
          amount,
          tax_included: false,
          tax_rate: 10,
          page: 1,
        },
      ],
      pages: 1,
    })
    const content = screen.getByRole("grid", { name: `明細${amount}` }).firstElementChild
    return {
      total: parseFloat((content as HTMLElement).style.minWidth),
      amount: parseFloat(cell("金額").style.flexBasis),
    }
  }
  // 枠の幅は、画面が1280pxなら564px、1366pxなら607px（縦のスクロールバーが出ると592px）。
  expect(widthOf(800_000).total).toBeLessThanOrEqual(564)
  expect(widthOf(1_234_567).total).toBeLessThanOrEqual(592)
  // 桁が多ければ列を広げ、折り返さない。
  expect(widthOf(123_456_789).amount).toBeGreaterThan(widthOf(1_234_568).amount)
})
