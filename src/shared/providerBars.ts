import type { AntigravityUsageData, GrokUsageData } from './usageProviders'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const MONTH_MS = 30 * 24 * 60 * 60 * 1000
const FIVE_H_MS = 5 * 60 * 60 * 1000

export const GROK_BAR_COLOR = '#fbbf24'
export const AGY_BAR_COLOR = '#2dd4bf'

/** One compact / ultra / detail row. utilization null is a status line, not 0%. */
export interface ProviderBar {
  key: string
  label: string
  detailLabel: string
  ultraLabel: string
  color: string
  utilization: number | null
  resetDate: string | null
  periodMs: number | null
  /** i18n key. Null shows an em dash (still loading). */
  messageKey: string | null
  messageArg?: string
}

export function grokProviderBars(args: {
  enabled: boolean
  showWeekly: boolean
  showMonthly: boolean
  usage?: GrokUsageData | null
  /** Compact and detail keep a status row when no window was reported. Ultra does not. */
  placeholders: boolean
}): ProviderBar[] {
  if (!args.enabled || (!args.showWeekly && !args.showMonthly)) return []
  const usage = args.usage ?? null
  const bars: ProviderBar[] = []
  if (args.showWeekly && usage?.weekly) {
    bars.push(dataBar('grok-weekly', 'Grok W', 'Grok weekly', 'GkW', GROK_BAR_COLOR, usage.weekly, WEEK_MS))
  }
  if (args.showMonthly && usage?.monthly) {
    bars.push(dataBar('grok-monthly', 'Grok M', 'Grok monthly', 'GkM', GROK_BAR_COLOR, usage.monthly, MONTH_MS))
  }
  if (bars.length === 0 && args.placeholders) {
    const messageKey = usage && usage.status !== 'ok' ? grokMessageKey(usage.status) : null
    bars.push(statusBar('grok-status', 'Grok', 'Grok', GROK_BAR_COLOR, messageKey))
  }
  return bars
}

export function agyProviderBars(args: {
  enabled: boolean
  show5h: boolean
  showWeekly: boolean
  usage?: AntigravityUsageData | null
  placeholders: boolean
}): ProviderBar[] {
  if (!args.enabled || (!args.show5h && !args.showWeekly)) return []
  const usage = args.usage ?? null
  const bars: ProviderBar[] = []
  if (args.show5h && usage?.fiveHour) {
    bars.push(dataBar('agy-5h', 'Agy 5h', 'Antigravity 5h', 'A5h', AGY_BAR_COLOR, usage.fiveHour, FIVE_H_MS))
  }
  if (args.showWeekly && usage?.weekly) {
    bars.push(dataBar('agy-weekly', 'Agy 7d', 'Antigravity weekly', 'A7d', AGY_BAR_COLOR, usage.weekly, WEEK_MS))
  }
  if (bars.length === 0 && args.placeholders) {
    const version = usage?.status === 'version' ? usage.version : null
    const messageKey = !usage || usage.status === 'ok'
      ? null
      : (version ? 'agyVersionKnown' : agyMessageKey(usage.status))
    bars.push(statusBar('agy-status', 'Agy', 'Antigravity', AGY_BAR_COLOR, messageKey, version ?? undefined))
  }
  return bars
}

function dataBar(
  key: string,
  label: string,
  detailLabel: string,
  ultraLabel: string,
  color: string,
  window: { utilization: number; resetDate: string | null },
  periodMs: number,
): ProviderBar {
  return {
    key, label, detailLabel, ultraLabel, color,
    utilization: window.utilization,
    resetDate: window.resetDate,
    periodMs,
    messageKey: null,
  }
}

function statusBar(key: string, label: string, detailLabel: string, color: string, messageKey: string | null, messageArg?: string): ProviderBar {
  return {
    key, label, detailLabel, ultraLabel: label, color,
    utilization: null,
    resetDate: null,
    periodMs: null,
    messageKey,
    messageArg,
  }
}

function grokMessageKey(status: GrokUsageData['status']): string {
  switch (status) {
    case 'signed-out': return 'grokSignedOut'
    case 'expired': return 'grokExpired'
    case 'unavailable': return 'grokUnavailable'
    case 'unsupported': return 'grokUnsupported'
    case 'error': return 'grokError'
    default: return 'grokError'
  }
}

function agyMessageKey(status: AntigravityUsageData['status']): string {
  switch (status) {
    case 'signed-out': return 'agySignedOut'
    case 'locked': return 'agyLocked'
    case 'cli-missing': return 'agyCliMissing'
    case 'version': return 'agyVersion'
    case 'disabled': return 'agyDisabled'
    case 'empty': return 'agyEmpty'
    default: return 'agyError'
  }
}
