import { useCallback, useSyncExternalStore } from "react"

/** 今の画面が条件に当てはまるか。画面の幅や向きが変わると追従する。 */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    useCallback(
      (notify) => {
        const media = window.matchMedia(query)
        media.addEventListener("change", notify)
        return () => media.removeEventListener("change", notify)
      },
      [query]
    ),
    () => window.matchMedia(query).matches,
    () => false
  )
}

/** Sidebar を引き出しで開く幅。globals.css の md と揃える。 */
export function useIsMobile(): boolean {
  return useMedia("(max-width: 780px)")
}
