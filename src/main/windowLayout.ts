import type { Settings, ViewMode } from './settings'
import type { BetaProvidersData, UsageData, UsageEntry } from './claudeApi'
import type { CcPaceData } from './ccPaceMeter'
import { WEEKLY_FIELD_DEFS } from './fieldDefs'
import { agyProviderBars, grokProviderBars } from '../shared/providerBars'

export const DETAIL_W = 360
export const DETAIL_H_BASE = 580
export const DETAIL_BETA_H = 88
export const COMPACT_W = 320
export const COMPACT_BAR_H = 38
export const COMPACT_BTN_H = 28
export const COMPACT_PAD = 8
export const COMPACT_CCPACE_H = 14
export const ULTRA_W = 160
export const ULTRA_BAR_H = 18
export const ULTRA_HANDLE_H = 4
export const ULTRA_PAD = 4

export function getCompactHeight(settings: Settings, ccPace?: CcPaceData | null, beta?: BetaProvidersData | null): number {
  const showFields = settings.tray.showFields ?? {}
  const bp = settings.betaProviders ?? {}
  const claudeCount = [
    settings.tray.show5h,
    ...WEEKLY_FIELD_DEFS.map(f => showFields[f.key] ?? false),
    settings.tray.showExtra,
  ].filter(Boolean).length
  // Compact always draws a fallback 5h bar when every Claude toggle is off.
  const renderedClaude = claudeCount > 0 ? claudeCount : 1
  const codexCount = [
    settings.codex?.enabled && (settings.tray.showCodexPrimary ?? true),
    settings.codex?.enabled && (settings.tray.showCodexSecondary ?? true),
    settings.codex?.enabled && (settings.tray.showCodexCredits ?? true) && (beta?.codex?.hasCredits ?? false),
  ].filter(Boolean).length
  const count = renderedClaude
    + (bp.copilot?.enabled ? 1 : 0)
    + codexCount
    + grokProviderBars({
      enabled: bp.grok?.enabled ?? false,
      showWeekly: settings.tray.showGrokWeekly ?? true,
      showMonthly: settings.tray.showGrokMonthly ?? true,
      usage: beta?.grok,
      placeholders: true,
    }).length
    + agyProviderBars({
      enabled: bp.agy?.enabled ?? false,
      show5h: settings.tray.showAgy5h ?? true,
      showWeekly: settings.tray.showAgyWeekly ?? true,
      usage: beta?.agy,
      placeholders: true,
    }).length
  const ccPaceExtra = (settings.tray.show5h && ccPace?.available && ccPace.burnRateCostPerMin != null) ? COMPACT_CCPACE_H : 0
  const codexPaceExtra = (settings.codex?.enabled && (settings.tray.showCodexPrimary ?? true)
    && beta?.codex?.pace?.available && beta.codex.pace.burnRatePercentPerMin != null) ? COMPACT_CCPACE_H : 0
  return COMPACT_BTN_H + COMPACT_BAR_H * count + COMPACT_PAD + ccPaceExtra + codexPaceExtra
}

export function getDetailHeight(settings: Settings, beta?: BetaProvidersData | null): number {
  const bp = settings.betaProviders ?? {}
  const codexCredits = settings.codex?.enabled && beta?.codex?.hasCredits ? 1 : 0
  const betaCount = (bp.copilot?.enabled ? 1 : 0)
    + (settings.codex?.enabled ? 2 : 0)
    + codexCredits
    + grokProviderBars({
      enabled: bp.grok?.enabled ?? false,
      showWeekly: settings.tray.showGrokWeekly ?? true,
      showMonthly: settings.tray.showGrokMonthly ?? true,
      usage: beta?.grok,
      placeholders: true,
    }).length
    + agyProviderBars({
      enabled: bp.agy?.enabled ?? false,
      show5h: settings.tray.showAgy5h ?? true,
      showWeekly: settings.tray.showAgyWeekly ?? true,
      usage: beta?.agy,
      placeholders: true,
    }).length
  const codexPaceExtra = beta?.codex?.pace?.available ? 18 : 0
  const resetCreditsExtra = (beta?.codex?.rateLimitResetCreditsAvailable ?? 0) > 0 ? 14 : 0
  return DETAIL_H_BASE + betaCount * DETAIL_BETA_H + codexPaceExtra + resetCreditsExtra
}

export function getUltraHeight(settings: Settings, usage?: UsageData | null, beta?: BetaProvidersData | null): number {
  const showFields = settings.tray.showFields ?? {}
  const bp = settings.betaProviders ?? {}
  const usageRecord = usage as Record<string, UsageEntry | null> | null | undefined
  let count = 0
  if (settings.tray.show5h) count++
  for (const f of WEEKLY_FIELD_DEFS) {
    if ((showFields[f.key] ?? false) && (!usageRecord || usageRecord[f.key] != null)) count++
  }
  if (settings.tray.showExtra && (!usage || usage.extra_usage != null)) count++
  if (bp.copilot?.enabled && (!beta || beta.copilot != null)) count++
  if (settings.codex?.enabled) {
    if ((settings.tray.showCodexPrimary ?? true) && (!beta || !beta.codex || beta.codex.fiveHourUtilization != null)) count++
    if (settings.tray.showCodexSecondary ?? true) count++
    if ((settings.tray.showCodexCredits ?? true) && beta?.codex?.hasCredits) count++
  }
  count += grokProviderBars({
    enabled: bp.grok?.enabled ?? false,
    showWeekly: settings.tray.showGrokWeekly ?? true,
    showMonthly: settings.tray.showGrokMonthly ?? true,
    usage: beta?.grok,
    placeholders: false,
  }).length
  count += agyProviderBars({
    enabled: bp.agy?.enabled ?? false,
    show5h: settings.tray.showAgy5h ?? true,
    showWeekly: settings.tray.showAgyWeekly ?? true,
    usage: beta?.agy,
    placeholders: false,
  }).length
  count = Math.max(count, 1)
  return ULTRA_HANDLE_H + count * ULTRA_BAR_H - 2 + ULTRA_PAD
}

export function getWindowSize(mode: ViewMode, settings: Settings, usage?: UsageData | null, beta?: BetaProvidersData | null, ccPace?: CcPaceData | null): { w: number; h: number } {
  if (mode === 'ultra') return { w: ULTRA_W, h: getUltraHeight(settings, usage, beta) }
  if (mode === 'compact') return { w: COMPACT_W, h: getCompactHeight(settings, ccPace, beta) }
  return { w: DETAIL_W, h: getDetailHeight(settings, beta) }
}
