import { describe, expect, it } from 'vitest'
import type { Settings } from './settings'
import type { BetaProvidersData } from './claudeApi'
import { getCompactHeight, getDetailHeight, getUltraHeight, COMPACT_BAR_H, DETAIL_BETA_H, ULTRA_BAR_H } from './windowLayout'

function settings(partial: Partial<Settings> = {}): Settings {
  return {
    token: '',
    launchAtLogin: false,
    autoUpdate: true,
    updateIntervalMinutes: 10,
    viewMode: 'compact',
    language: 'en',
    theme: 'dark',
    tray: {
      show5h: true,
      showExtra: false,
      showFields: {},
      showCodexPrimary: false,
      showCodexSecondary: false,
      showCodexCredits: false,
      showGrokWeekly: true,
      showGrokMonthly: true,
      showAgy5h: true,
      showAgyWeekly: true,
    },
    window: { opacity: 90, alwaysOnTop: true },
    alerts: {},
    pace: { workHoursOnly: false, workDayStart: 5, workDayEnd: 22, excludeWeekends: true },
    codex: { enabled: false },
    betaProviders: {},
    ...partial,
  }
}

describe('provider window bars', () => {
  it('grows compact and detail height for each Grok and Antigravity window', () => {
    const base = settings()
    const enabled = settings({
      betaProviders: { grok: { enabled: true }, agy: { enabled: true } },
    })
    const beta = {
      copilot: null,
      codex: null,
      grok: {
        status: 'ok' as const,
        planType: 'pro',
        weekly: { utilization: 10, resetDate: null },
        monthly: { utilization: 20, resetDate: null },
      },
      agy: {
        status: 'ok' as const,
        version: null,
        fiveHour: { utilization: 30, resetDate: null },
        weekly: { utilization: 40, resetDate: null },
      },
    } satisfies BetaProvidersData

    expect(getCompactHeight(enabled, null, beta) - getCompactHeight(base, null, beta)).toBe(COMPACT_BAR_H * 4)
    expect(getDetailHeight(enabled, beta) - getDetailHeight(base, beta)).toBe(DETAIL_BETA_H * 4)
    expect(getUltraHeight(enabled, null, beta) - getUltraHeight(base, null, beta)).toBe(ULTRA_BAR_H * 4)
  })

  it('counts weekly-only Grok plus both Antigravity windows, with no monthly placeholder', () => {
    const base = settings()
    const enabled = settings({
      betaProviders: { grok: { enabled: true }, agy: { enabled: true } },
    })
    const beta = {
      copilot: null,
      codex: null,
      grok: {
        status: 'ok' as const,
        planType: 'SuperGrok',
        weekly: { utilization: 28, resetDate: '2026-12-16T04:00:00.000Z' },
        monthly: null,
      },
      agy: {
        status: 'ok' as const,
        version: null,
        fiveHour: { utilization: 18, resetDate: '2026-12-11T20:00:00.000Z' },
        weekly: { utilization: 34, resetDate: '2026-12-16T06:00:00.000Z' },
      },
    } satisfies BetaProvidersData

    expect(getCompactHeight(enabled, null, beta) - getCompactHeight(base, null, beta)).toBe(COMPACT_BAR_H * 3)
    expect(getDetailHeight(enabled, beta) - getDetailHeight(base, beta)).toBe(DETAIL_BETA_H * 3)
    expect(getUltraHeight(enabled, null, beta) - getUltraHeight(base, null, beta)).toBe(ULTRA_BAR_H * 3)
  })

  it('reserves one status row in compact and detail when usage is unavailable, and none in ultra', () => {
    const enabled = settings({ betaProviders: { grok: { enabled: true } } })
    const beta = {
      copilot: null,
      codex: null,
      grok: { status: 'unavailable' as const, planType: 'free', weekly: null, monthly: null },
      agy: null,
    } satisfies BetaProvidersData
    const off = settings()
    expect(getCompactHeight(enabled, null, beta) - getCompactHeight(off, null, beta)).toBe(COMPACT_BAR_H)
    expect(getDetailHeight(enabled, beta) - getDetailHeight(off, beta)).toBe(DETAIL_BETA_H)
    expect(getUltraHeight(enabled, null, beta)).toBe(getUltraHeight(off, null, beta))
  })

  it('keeps a fallback compact bar when every Claude toggle is off and a beta provider is on', () => {
    const onlyCopilot = settings({
      tray: {
        show5h: false,
        showExtra: false,
        showFields: {},
        showCodexPrimary: false,
        showCodexSecondary: false,
        showCodexCredits: false,
      },
      betaProviders: { copilot: { enabled: true } },
    })
    const none = settings({
      tray: {
        show5h: false,
        showExtra: false,
        showFields: {},
        showCodexPrimary: false,
        showCodexSecondary: false,
        showCodexCredits: false,
      },
    })
    expect(getCompactHeight(onlyCopilot) - getCompactHeight(none)).toBe(COMPACT_BAR_H)
  })
})
