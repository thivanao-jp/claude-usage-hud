import { describe, expect, it } from 'vitest'
import {
  ULTRA_HOVER_IDLE_POLL_MS,
  ULTRA_HOVER_OUTSET_PX,
  ULTRA_HOVER_POLL_MS,
  ULTRA_HOVER_SHOW_EXTRA_PX,
  UltraHoverController,
  UltraHoverHost,
  UltraHoverState,
  decideUltraHover,
  pointerInHoverZone,
  pointerOverBounds,
} from './ultraHoverHide'

function state(overrides: Partial<UltraHoverState> = {}): UltraHoverState {
  return {
    hoverHide: true,
    viewMode: 'ultra',
    screenshotMode: false,
    windowVisible: true,
    dragging: false,
    pointerInside: false,
    pointerNearby: true,
    opacityPercent: 90,
    clickThrough: true,
    ...overrides,
  }
}

function harness(initial: Partial<UltraHoverState> = {}) {
  const opacity: number[] = []
  const ignore: boolean[] = []
  const events: string[] = []
  let scheduled: (() => void) | null = null
  let scheduledMs: number | null = null
  const cancelled = { n: 0 }
  const current = state(initial)
  const host: UltraHoverHost = {
    getState: () => current,
    setOpacity: (value) => { opacity.push(value); events.push(`opacity:${value}`) },
    setIgnoreMouseEvents: (value) => { ignore.push(value); events.push(`ignore:${value}`) },
    schedule: (run, ms) => {
      scheduled = run
      scheduledMs = ms
      return 1
    },
    cancel: () => {
      scheduled = null
      cancelled.n += 1
    },
  }
  const controller = new UltraHoverController(host)
  return {
    controller,
    current,
    opacity,
    ignore,
    events,
    get cancels() { return cancelled.n },
    scheduled: () => scheduled,
    scheduledMs: () => scheduledMs,
  }
}

describe('pointerOverBounds', () => {
  const bounds = { x: 10, y: 20, width: 100, height: 40 }

  it('includes the top-left edge and excludes the far edges', () => {
    expect(pointerOverBounds({ x: 10, y: 20 }, bounds)).toBe(true)
    expect(pointerOverBounds({ x: 109, y: 59 }, bounds)).toBe(true)
    expect(pointerOverBounds({ x: 110, y: 20 }, bounds)).toBe(false)
    expect(pointerOverBounds({ x: 10, y: 60 }, bounds)).toBe(false)
    expect(pointerOverBounds({ x: 9, y: 20 }, bounds)).toBe(false)
  })

  it('handles negative screen coordinates', () => {
    const negative = { x: -200, y: -50, width: 80, height: 30 }
    expect(pointerOverBounds({ x: -200, y: -50 }, negative)).toBe(true)
    expect(pointerOverBounds({ x: -120, y: -50 }, negative)).toBe(false)
  })
})

describe('pointerInHoverZone', () => {
  const bounds = { x: 100, y: 40, width: 80, height: 30 }
  const justOutside = { x: bounds.x - ULTRA_HOVER_OUTSET_PX, y: bounds.y }
  const betweenThresholds = {
    x: bounds.x - ULTRA_HOVER_OUTSET_PX - Math.floor(ULTRA_HOVER_SHOW_EXTRA_PX / 2),
    y: bounds.y,
  }
  const clear = { x: bounds.x - ULTRA_HOVER_OUTSET_PX - ULTRA_HOVER_SHOW_EXTRA_PX - 1, y: bounds.y }

  it('hides before the pointer covers the window and does not flicker on the edge', () => {
    expect(pointerInHoverZone(justOutside, bounds, false)).toBe(true)
    expect(pointerInHoverZone(betweenThresholds, bounds, false)).toBe(false)
    expect(pointerInHoverZone(betweenThresholds, bounds, true)).toBe(true)
    expect(pointerInHoverZone(clear, bounds, true)).toBe(false)
    expect(pointerInHoverZone({ x: 110, y: 50 }, bounds, false)).toBe(true)
  })
})

describe('decideUltraHover', () => {
  it('hides and clicks through while the pointer is over Ultra', () => {
    expect(decideUltraHover(state({ pointerInside: true }))).toEqual({
      engaged: true,
      hidden: true,
      opacity: 0,
      ignoreMouse: true,
    })
  })

  it('restores the configured opacity when the pointer leaves, and keeps click-through', () => {
    expect(decideUltraHover(state({ pointerInside: false, opacityPercent: 90, clickThrough: true }))).toEqual({
      engaged: true,
      hidden: false,
      opacity: 0.9,
      ignoreMouse: true,
    })
  })

  it('treats a missing hover-hide key as ON and a missing click-through key as ON', () => {
    expect(decideUltraHover(state({ hoverHide: undefined, clickThrough: undefined, pointerInside: true })).hidden).toBe(true)
    expect(decideUltraHover(state({ hoverHide: undefined, clickThrough: undefined, pointerInside: false })).ignoreMouse).toBe(true)
  })

  it('lets clicks through while hidden even when click-through is off', () => {
    const hidden = decideUltraHover(state({ clickThrough: false, pointerInside: true }))
    expect(hidden.hidden).toBe(true)
    expect(hidden.ignoreMouse).toBe(true)
    expect(hidden.opacity).toBe(0)
  })

  it('accepts clicks on the visible Ultra window when click-through is off and the pointer is outside', () => {
    const visible = decideUltraHover(state({ clickThrough: false, pointerInside: false }))
    expect(visible.hidden).toBe(false)
    expect(visible.ignoreMouse).toBe(false)
    expect(visible.opacity).toBe(0.9)
  })

  it('does not hide in compact, detail, screenshot mode, while dragging, or when the setting is off', () => {
    for (const overrides of [
      { viewMode: 'compact' as const, pointerInside: true },
      { viewMode: 'detail' as const, pointerInside: true },
      { screenshotMode: true, pointerInside: true },
      { dragging: true, pointerInside: true },
      { windowVisible: false, pointerInside: true },
      { hoverHide: false, pointerInside: true },
    ]) {
      const decision = decideUltraHover(state(overrides))
      expect(decision.engaged).toBe(false)
      expect(decision.hidden).toBe(false)
      expect(decision.opacity).toBe(0.9)
    }
  })
})

describe('UltraHoverController', () => {
  it('hides on pointer entry and restores opacity when the pointer leaves', () => {
    const h = harness()
    h.controller.sync()
    expect(h.scheduledMs()).toBe(ULTRA_HOVER_POLL_MS)
    expect(h.opacity).toEqual([0.9])
    expect(h.ignore).toEqual([true])

    h.current.pointerInside = true
    h.scheduled()!()
    expect(h.opacity).toEqual([0.9, 0])
    expect(h.ignore).toEqual([true, true])
    expect(h.controller.isHidden).toBe(true)

    h.scheduled()!()
    expect(h.opacity).toEqual([0.9, 0])

    h.current.pointerInside = false
    h.scheduled()!()
    expect(h.opacity).toEqual([0.9, 0, 0.9])
    expect(h.controller.isHidden).toBe(false)
    expect(h.controller.isEngaged).toBe(true)
    expect(h.cancels).toBe(0)
  })

  it('polls every frame near the window and more slowly when the pointer is far', () => {
    const h = harness({ pointerInside: false, pointerNearby: false })
    h.controller.sync()
    expect(h.scheduledMs()).toBe(ULTRA_HOVER_IDLE_POLL_MS)

    h.current.pointerNearby = true
    h.scheduled()!()
    expect(h.scheduledMs()).toBe(ULTRA_HOVER_POLL_MS)
    expect(h.cancels).toBe(1)

    h.scheduled()!()
    expect(h.cancels).toBe(1)

    h.current.pointerInside = true
    h.current.pointerNearby = false
    h.scheduled()!()
    expect(h.controller.isHidden).toBe(true)
    expect(h.scheduledMs()).toBe(ULTRA_HOVER_POLL_MS)
  })

  it('lets clicks through before the window fades when click-through is off', () => {
    const h = harness({ clickThrough: false, pointerInside: false })
    h.controller.sync()
    h.current.pointerInside = true
    h.scheduled()!()
    expect(h.events.slice(-2)).toEqual(['ignore:true', 'opacity:0'])
  })

  it('ignores further pointer samples once hidden so the poller owns leave detection', () => {
    const h = harness({ pointerInside: true })
    h.controller.notePointerActivity()
    expect(h.opacity).toEqual([0])
    h.current.pointerInside = false
    h.controller.notePointerActivity()
    expect(h.opacity).toEqual([0])
    h.scheduled()!()
    expect(h.opacity).toEqual([0, 0.9])
  })

  it('stops the timer and restores the window when leaving Ultra', () => {
    const h = harness({ pointerInside: true })
    h.controller.sync()
    expect(h.controller.isHidden).toBe(true)
    h.current.viewMode = 'compact'
    h.current.pointerInside = true
    h.controller.sync()
    expect(h.controller.isEngaged).toBe(false)
    expect(h.controller.isHidden).toBe(false)
    expect(h.opacity.at(-1)).toBe(0.9)
    expect(h.ignore.at(-1)).toBe(false)
    expect(h.cancels).toBe(1)
    expect(h.scheduled()).toBeNull()
  })

  it('does not touch opacity or the mouse while compact', () => {
    const h = harness({ viewMode: 'compact', pointerInside: true })
    h.controller.sync()
    h.controller.notePointerActivity()
    expect(h.opacity).toEqual([])
    expect(h.ignore).toEqual([])
    expect(h.scheduled()).toBeNull()
  })

  it('does not hide during screenshot mode', () => {
    const h = harness({ screenshotMode: true, pointerInside: true, hoverHide: undefined })
    h.controller.sync()
    expect(h.opacity).toEqual([])
    expect(h.controller.isHidden).toBe(false)
    expect(h.scheduled()).toBeNull()
  })

  it('defaults a missing setting to ON for an existing install', () => {
    const h = harness({ hoverHide: undefined, pointerInside: true })
    h.controller.sync()
    expect(h.controller.isHidden).toBe(true)
    expect(h.opacity).toEqual([0])
    expect(h.ignore).toEqual([true])
  })

  it('stays visible and clickable when the setting is off', () => {
    const h = harness({ hoverHide: false, pointerInside: true, clickThrough: false })
    h.controller.sync()
    expect(h.opacity).toEqual([])
    expect(h.ignore).toEqual([])
  })

  it('returns to click-through without hiding when hover-hide is turned off in Ultra', () => {
    const h = harness({ pointerInside: false, clickThrough: true })
    h.controller.sync()
    h.current.hoverHide = false
    h.controller.sync()
    expect(h.controller.isEngaged).toBe(false)
    expect(h.opacity.at(-1)).toBe(0.9)
    expect(h.ignore.at(-1)).toBe(true)
    expect(h.cancels).toBe(1)
  })

  it('suspends hiding while dragging and resumes from the pointer position afterward', () => {
    const h = harness({ pointerInside: true, clickThrough: false })
    h.controller.sync()
    expect(h.controller.isHidden).toBe(true)
    const callsDuringHide = h.opacity.length

    h.current.dragging = true
    h.controller.sync()
    expect(h.opacity.length).toBe(callsDuringHide)
    expect(h.ignore.at(-1)).toBe(false)
    expect(h.controller.isEngaged).toBe(false)
    expect(h.cancels).toBe(1)

    h.current.dragging = false
    h.current.pointerInside = false
    h.controller.forgetPresentation()
    h.controller.sync()
    expect(h.opacity.at(-1)).toBe(0.9)
    expect(h.ignore.at(-1)).toBe(false)
    expect(h.controller.isHidden).toBe(false)
    expect(h.controller.isEngaged).toBe(true)
  })

  it('restores opacity when the window is hidden from the tray while hover-hidden', () => {
    const h = harness({ pointerInside: true })
    h.controller.sync()
    h.current.windowVisible = false
    h.controller.sync()
    expect(h.opacity.at(-1)).toBe(0.9)
    expect(h.controller.isHidden).toBe(false)
    expect(h.cancels).toBe(1)
  })

  it('reset drops the timer without touching a destroyed window', () => {
    const h = harness({ pointerInside: true })
    h.controller.sync()
    const opacityCalls = h.opacity.length
    h.controller.reset()
    expect(h.cancels).toBe(1)
    expect(h.opacity.length).toBe(opacityCalls)
    expect(h.controller.isEngaged).toBe(false)
    h.controller.sync()
    expect(h.scheduled()).not.toBeNull()
  })
})
