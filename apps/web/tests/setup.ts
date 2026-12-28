import "@testing-library/jest-dom/vitest"

import { cleanup, configure } from "@testing-library/react"
import { afterEach } from "vitest"

configure({
  asyncUtilTimeout: 5_000,
  // 失敗の原因が埋もれるため、画面全体のHTMLは出さない。
  getElementError: (message) => new Error(message ?? "要素が見つかりません。"),
})

// 配置と描画を行わない jsdom にない機能だけを補う。
window.matchMedia = (query) =>
  ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaQueryList
window.scrollTo = () => {}
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Element.prototype.scrollIntoView = () => {}
Element.prototype.hasPointerCapture = () => false
Element.prototype.setPointerCapture = () => {}

// 配置がないと、原本と入力欄の境界が画面の左上に重なり、すべてのクリックを幅の変更として受け取る。
const measure = Element.prototype.getBoundingClientRect
Element.prototype.getBoundingClientRect = function () {
  return this.hasAttribute("data-separator") ? new DOMRect(-1000, 0, 1, 1) : measure.call(this)
}

afterEach(cleanup)
