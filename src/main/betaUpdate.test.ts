import { describe, expect, it } from 'vitest'
import type { BetaProvidersData } from './claudeApi'
import type { Settings } from './settings'
import { BetaPublishGate, seedBetaResults } from './betaUpdate'
import { COMPACT_BAR_H, getCompactHeight } from './windowLayout'

const agy = {
  status: 'ok' as const,
  version: null,
  fiveHour: { utilization: 75, resetDate: '2026-12-11T18:00:00.000Z' },
  weekly: { utilization: 20, resetDate: '2026-12-18T00:00:00.000Z' },
}

const previous: BetaProvidersData = {
  copilot: { used: 10, limit: 200, utilization: 5, resetDate: null, planType: 'individual' },
  codex: null,
  grok: null,
  agy,
}

function compactSettings(): Settings {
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
      showCodexPrimary: true,
      showCodexSecondary: true,
      showCodexCredits: false,
      showGrokWeekly: true,
      showGrokMonthly: true,
      showAgy5h: true,
      showAgyWeekly: true,
    },
    window: { opacity: 90, alwaysOnTop: true },
    alerts: {},
    pace: { workHoursOnly: false, workDayStart: 5, workDayEnd: 22, excludeWeekends: true },
    codex: { enabled: true },
    betaProviders: { copilot: { enabled: true }, grok: { enabled: true }, agy: { enabled: true } },
  }
}

describe('beta poll snapshots', () => {
  it('keeps the Antigravity weekly bar while faster providers publish first', () => {
    const enabled = { copilot: true, codex: true, grok: true, agy: true }
    const inflight = seedBetaResults(previous, enabled)
    inflight.copilot = { used: 20, limit: 200, utilization: 10, resetDate: null, planType: 'individual' }
    inflight.grok = { status: 'ok', planType: 'pro', weekly: { utilization: 12, resetDate: null }, monthly: null }

    expect(inflight.agy?.weekly).toEqual(agy.weekly)
    expect(inflight.agy?.fiveHour).toEqual(agy.fiveHour)
    const settings = compactSettings()
    expect(getCompactHeight(settings, null, inflight)).toBe(getCompactHeight(settings, null, previous))
    expect(getCompactHeight(settings, null, inflight) - getCompactHeight(settings, null, { ...inflight, agy: null }))
      .toBe(COMPACT_BAR_H)
  })

  it('clears a provider that was turned off instead of leaving its last bar up', () => {
    const seeded = seedBetaResults(previous, { copilot: true, codex: false, grok: false, agy: false })
    expect(seeded.agy).toBeNull()
    expect(seeded.copilot).toBe(previous.copilot)
  })

  it('ignores a slower poll once a newer one has started', () => {
    const gate = new BetaPublishGate()
    const first = gate.begin()
    const second = gate.begin()
    expect(gate.isCurrent(first)).toBe(false)
    expect(gate.isCurrent(second)).toBe(true)
  })
})
