import { describe, expect, it } from 'vitest'
import { createDefaultSettings, mergeLoadedSettings } from './settingsMerge'
import { createDefaultManualQuotas } from '../shared/manualQuotas'

/** v1.2.7 が保存する settings.json の形（サンプル値。実際の利用者の設定ではない） */
function v127Settings(): Record<string, unknown> {
  return {
    token: '',
    orgUuid: 'sample-org-uuid',
    launchAtLogin: true,
    autoUpdate: true,
    updateIntervalMinutes: 1,
    viewMode: 'ultra',
    language: 'ja',
    theme: 'dark',
    tray: {
      show5h: true,
      showExtra: false,
      showFields: { seven_day: true, seven_day_oauth_apps: true },
      showCodexPrimary: true,
      showCodexSecondary: false,
      showCodexCredits: true,
    },
    window: {
      opacity: 80,
      alwaysOnTop: true,
      clickThrough: false,
      compactX: 10,
      compactY: 20,
      ultraPosition: 'top-left',
      layouts: { 'sample-signature': { viewMode: 'compact', compactX: 10, compactY: 20 } },
    },
    alerts: { five_hour: 90, codex_primary: 80 },
    pace: { workHoursOnly: true, workDayStart: 9, workDayEnd: 18, excludeWeekends: true },
    codex: { enabled: true, creditGaugeMax: 500 },
    ccPaceCalibration: { estimatedLimitTokens: 620000, estimatedLimitUsd: 18.5, sampleCount: 6, updatedAt: '2026-11-01T00:00:00.000Z' },
  }
}

describe('settings migration', () => {
  it('returns fresh defaults for missing or broken files', () => {
    for (const raw of [undefined, null, 'x', 3, []]) {
      expect(mergeLoadedSettings(raw)).toEqual(createDefaultSettings())
    }
  })

  it('loads a v1.2.7 settings file unchanged and adds disabled Antigravity/Grok defaults', () => {
    const saved = v127Settings()
    const merged = mergeLoadedSettings(JSON.parse(JSON.stringify(saved)))
    // 既存のキーは値ごとそのまま残る
    for (const [key, value] of Object.entries(saved)) {
      if (key === 'tray' || key === 'window' || key === 'alerts' || key === 'pace' || key === 'codex') {
        expect(merged[key as keyof typeof merged]).toMatchObject(value as object)
      } else {
        expect(merged[key as keyof typeof merged]).toEqual(value)
      }
    }
    expect(merged.manualQuotas).toEqual(createDefaultManualQuotas())
  })

  it('round-trips through JSON without losing old or new keys', () => {
    const first = mergeLoadedSettings(v127Settings())
    first.manualQuotas.grok.enabled = true
    first.manualQuotas.grok.contract = 'x-subscription'
    first.manualQuotas.grok.window.observation = {
      state: 'value', basis: 'used', percent: 42, resetsAt: '2026-12-03T01:00:00.000Z', observedAt: '2026-11-29T02:55:00.000Z',
    }
    const reloaded = mergeLoadedSettings(JSON.parse(JSON.stringify(first)))
    expect(reloaded).toEqual(first)
  })

  it('keeps keys written by newer versions so a downgrade and re-upgrade does not drop them', () => {
    const merged = mergeLoadedSettings({ ...v127Settings(), futureFeature: { enabled: true } }) as unknown as Record<string, unknown>
    expect(merged.futureFeature).toEqual({ enabled: true })
  })

  it('still migrates pre-1.0 tray flags and the beta Codex provider', () => {
    const merged = mergeLoadedSettings({
      tray: { show5h: true, show7d: false, showOauth: true, showExtra: true },
      betaProviders: { codex: { enabled: true }, copilot: { enabled: true } },
    })
    expect(merged.tray.showFields).toMatchObject({ seven_day: false, seven_day_oauth_apps: true, seven_day_opus: false })
    expect(merged.codex).toEqual({ enabled: true, creditGaugeMax: 1000 })
    expect(merged.betaProviders?.copilot).toEqual({ enabled: true })
  })

  it('does not share nested default objects between calls', () => {
    const a = createDefaultSettings()
    a.window.compactX = 123
    a.manualQuotas.antigravity.enabled = true
    const b = createDefaultSettings()
    expect(b.window.compactX).toBeUndefined()
    expect(b.manualQuotas.antigravity.enabled).toBe(false)
  })
})
