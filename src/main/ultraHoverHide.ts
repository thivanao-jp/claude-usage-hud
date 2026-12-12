/**
 * Ultra の「ホバーで隠す」。
 *
 * BrowserWindow.hide() / show() は macOS で Spaces・最前面・フルスクリーンオーバーレイを崩し、
 * show() がフォーカスを奪う。ウィンドウは残したまま setOpacity(0) と
 * setIgnoreMouseEvents(true) で見えなくし、下のアプリへクリックを通す。
 * 隠したあとはヒットテストが外れるので mouseleave は来ない。ポインタが領域を
 * 離れたかは画面座標のポーリングで判定する。間隔は時間のデバウンスではなく、
 * 近いときは 1 フレーム前後、遠いときは粗くする。縁の数ピクセルだけ再表示を遅らせ、
 * 点滅を防ぐ。HUD_SCREENSHOT_MODE、compact、detail では動かさない。
 */

/** ポインタが近いか、乗っているか、隠れているあいだ。 */
export const ULTRA_HOVER_POLL_MS = 8
/** ポインタが窓から離れているあいだ。進入前に速い間隔へ切り替える。 */
export const ULTRA_HOVER_IDLE_POLL_MS = 32
/** この距離の内側は速い間隔。速い移動でも窓に届く前に切り替わる。 */
export const ULTRA_HOVER_NEAR_PX = 192
/** 窓の外この分までを進入とみなし、カーソルが絵に重なる前にどける。 */
export const ULTRA_HOVER_OUTSET_PX = 12
/** 隠したあとは、さらにこの分だけ外へ出るまで再表示しない。 */
export const ULTRA_HOVER_SHOW_EXTRA_PX = 6

export interface Pointer {
  x: number
  y: number
}

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export type HoverViewMode = 'compact' | 'detail' | 'ultra'

export interface UltraHoverState {
  /** 未設定（既存の settings.json）は ON。明示的な false だけ OFF。 */
  hoverHide: boolean | undefined
  viewMode: HoverViewMode
  /** HUD_SCREENSHOT_MODE。撮影中にカーソル下で消えるとスクショが壊れる。 */
  screenshotMode: boolean
  /** トレイで隠している・閉じた・最小化中は対象外。 */
  windowVisible: boolean
  /** ドラッグ中は不透明度をドラッグ側に渡し、ホバー非表示を止める。 */
  dragging: boolean
  pointerInside: boolean
  /** 窓から ULTRA_HOVER_NEAR_PX 以内。速いポーリングに切り替える。 */
  pointerNearby: boolean
  /** 設定の不透明度（0〜100）。 */
  opacityPercent: number
  /** 未設定は ON（表示中の Ultra / Compact の既存の既定）。 */
  clickThrough: boolean | undefined
}

export interface UltraHoverDecision {
  /** true のあいだ、この制御が不透明度とマウス透過を持つ。 */
  engaged: boolean
  /** ポインタが乗っていて、完全に透明かつクリックを通す。 */
  hidden: boolean
  opacity: number
  ignoreMouse: boolean
}

export interface UltraHoverHost {
  getState(): UltraHoverState
  setOpacity(opacity: number): void
  setIgnoreMouseEvents(ignore: boolean): void
  schedule(run: () => void, ms: number): unknown
  cancel(handle: unknown): void
}

/** 左上は含み、右端・下端の次のピクセルは含まない。outset は四辺の外へ広げる。 */
export function pointerOverBounds(pointer: Pointer, bounds: WindowBounds, outset = 0): boolean {
  return pointer.x >= bounds.x - outset
    && pointer.y >= bounds.y - outset
    && pointer.x < bounds.x + bounds.width + outset
    && pointer.y < bounds.y + bounds.height + outset
}

/**
 * 表示中は OUTSET で早めに隠し、非表示中はさらに SHOW_EXTRA だけ外へ出るまで戻さない。
 * 時間では待たない。縁に止めたカーソルが 1px 揺れて点滅するのを防ぐ。
 */
export function pointerInHoverZone(pointer: Pointer, bounds: WindowBounds, currentlyHidden: boolean): boolean {
  const outset = currentlyHidden
    ? ULTRA_HOVER_OUTSET_PX + ULTRA_HOVER_SHOW_EXTRA_PX
    : ULTRA_HOVER_OUTSET_PX
  return pointerOverBounds(pointer, bounds, outset)
}

function clampOpacity(percent: number): number {
  if (!Number.isFinite(percent)) return 1
  return Math.min(1, Math.max(0, percent / 100))
}

export function decideUltraHover(state: UltraHoverState): UltraHoverDecision {
  const hoverHide = state.hoverHide !== false
  const clickThrough = state.clickThrough !== false
  const opacity = clampOpacity(state.opacityPercent)
  const engaged = hoverHide
    && state.viewMode === 'ultra'
    && !state.screenshotMode
    && state.windowVisible
    && !state.dragging

  if (!engaged) {
    return { engaged: false, hidden: false, opacity, ignoreMouse: false }
  }
  // ポインタが乗っているあいだは clickThrough がオフでも隠して下へ通す。
  // 離れているあいだの透過は、表示中 HUD の既存 clickThrough に従う。
  if (state.pointerInside) {
    return { engaged: true, hidden: true, opacity: 0, ignoreMouse: true }
  }
  return { engaged: true, hidden: false, opacity, ignoreMouse: clickThrough }
}

/**
 * 不透明度とマウス透過の適用を状態が変わったときだけ行う。
 * ポーリングや mousemove のたびに setOpacity / setIgnoreMouseEvents すると
 * macOS でフォーカスやカーソルがちらつく。
 */
export class UltraHoverController {
  private timer: unknown = null
  private timerMs: number | null = null
  private hidden = false
  private engaged = false
  private suspendedForDrag = false
  private appliedOpacity: number | null = null
  private appliedIgnore: boolean | null = null

  constructor(private readonly host: UltraHoverHost) {}

  get isHidden(): boolean {
    return this.hidden
  }

  get isEngaged(): boolean {
    return this.engaged
  }

  /** レンダラーからのポインタ進入。隠したあとの移動はポーリングに任せる。 */
  notePointerActivity(): void {
    if (this.hidden) return
    this.sync()
  }

  /** ドラッグ側が setOpacity したあと、次の sync が必ず書き直せるようにする。 */
  forgetPresentation(): void {
    this.appliedOpacity = null
    this.appliedIgnore = null
  }

  /** ウィンドウ破棄時。破棄済みウィンドウへ setOpacity しない。 */
  reset(): void {
    this.stopTimer()
    this.hidden = false
    this.engaged = false
    this.suspendedForDrag = false
    this.appliedOpacity = null
    this.appliedIgnore = null
  }

  sync(): void {
    const state = this.host.getState()
    const decision = decideUltraHover(state)

    if (!decision.engaged) {
      this.stopTimer()
      if (state.dragging) {
        if (this.hidden || this.engaged) {
          this.hidden = false
          this.engaged = false
          this.suspendedForDrag = true
          this.appliedOpacity = null
          this.releaseMouse()
        }
        return
      }
      if (this.suspendedForDrag || this.hidden || this.engaged) {
        this.suspendedForDrag = false
        this.hidden = false
        this.engaged = false
        // Ultra のまま設定を切ったときは、表示中の clickThrough に戻す。
        // compact / detail へ移るときはレンダラーが自分の透過を掛けるので、いったん受け取る。
        const handoffIgnore = state.viewMode === 'ultra'
          && state.windowVisible
          && !state.screenshotMode
          && state.clickThrough !== false
        this.apply(decision.opacity, handoffIgnore)
      }
      return
    }

    this.suspendedForDrag = false
    this.engaged = true
    this.hidden = decision.hidden
    const fast = decision.hidden || state.pointerInside || state.pointerNearby
    this.ensureTimer(fast ? ULTRA_HOVER_POLL_MS : ULTRA_HOVER_IDLE_POLL_MS)
    this.apply(decision.opacity, decision.ignoreMouse)
  }

  private ensureTimer(ms: number): void {
    if (this.timer != null && this.timerMs === ms) return
    this.stopTimer()
    this.timerMs = ms
    this.timer = this.host.schedule(() => this.sync(), ms)
  }

  private stopTimer(): void {
    if (this.timer == null) return
    this.host.cancel(this.timer)
    this.timer = null
    this.timerMs = null
  }

  private releaseMouse(): void {
    if (this.appliedIgnore === false) return
    this.appliedIgnore = false
    this.host.setIgnoreMouseEvents(false)
  }

  private apply(opacity: number, ignore: boolean): void {
    const opacityChanged = this.appliedOpacity !== opacity
    const ignoreChanged = this.appliedIgnore !== ignore
    if (!opacityChanged && !ignoreChanged) return
    // 隠すときは先にクリックを通す。戻すときは先に不透明度を戻してからクリックを受ける。
    // setOpacity がマウス透過を消す環境があるので、不透明度だけ変わったときも透過を書き直す。
    if (ignoreChanged && ignore) {
      this.appliedIgnore = true
      this.host.setIgnoreMouseEvents(true)
    }
    if (opacityChanged) {
      this.appliedOpacity = opacity
      this.host.setOpacity(opacity)
    }
    if (ignoreChanged && !ignore) {
      this.appliedIgnore = false
      this.host.setIgnoreMouseEvents(false)
    } else if (opacityChanged && !ignoreChanged) {
      this.host.setIgnoreMouseEvents(ignore)
    }
  }
}
