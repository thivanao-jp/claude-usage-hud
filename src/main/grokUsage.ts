import type { GrokUsageData, UsageWindow } from '../shared/usageProviders'

// Billing-field mapping adapted from stablyai/orca (MIT). See NOTICE.
// A missing creditUsagePercent is unavailable usage, never a synthesized 0%.

export interface GrokMoneyVal { val?: string | number }
export interface GrokUsagePeriod { type?: string; start?: string; end?: string }
export interface GrokBillingConfig {
  creditUsagePercent?: unknown
  currentPeriod?: GrokUsagePeriod
  billingPeriodStart?: string
  billingPeriodEnd?: string
  subscriptionTier?: string
  monthlyLimit?: GrokMoneyVal
  used?: GrokMoneyVal
  isUnifiedBillingUser?: boolean
}
export type GrokBillingResponse = GrokBillingConfig & { config?: GrokBillingConfig }

const BILLING_FIELDS: (keyof GrokBillingConfig)[] = [
  'creditUsagePercent', 'currentPeriod', 'billingPeriodStart', 'billingPeriodEnd',
  'subscriptionTier', 'monthlyLimit', 'used', 'isUnifiedBillingUser',
]

export function grokProxyBase(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.GROK_CLI_CHAT_PROXY_BASE_URL?.trim().replace(/\/$/, '')
  if (raw) {
    try {
      const url = new URL(raw)
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        return `${url.origin}${url.pathname.replace(/\/$/, '')}`
      }
    } catch { /* ignore invalid override */ }
  }
  return 'https://cli-chat-proxy.grok.com/v1'
}

export function resolveGrokBillingConfig(data: unknown): GrokBillingConfig | null {
  if (typeof data !== 'object' || data === null) return null
  const record = data as GrokBillingResponse
  if (record.config && typeof record.config === 'object') return record.config
  return BILLING_FIELDS.some(field => record[field] !== undefined) ? record : null
}

export function mapGrokBillingWindows(config: GrokBillingConfig): { weekly: UsageWindow | null; monthly: UsageWindow | null; planType: string | null } {
  return {
    weekly: mapWeekly(config),
    monthly: mapMonthly(config),
    planType: config.subscriptionTier?.trim() || null,
  }
}

/** `grok usage --json` for cursor-issued sessions. Returns null when the payload is not usage. */
export function parseGrokCliUsage(stdout: string): Pick<GrokUsageData, 'weekly' | 'monthly' | 'planType'> | null {
  const trimmed = stdout.trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end < start) return null
  let raw: unknown
  try { raw = JSON.parse(trimmed.slice(start, end + 1)) } catch { return null }
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (record.status !== 'ok') return null
  if (typeof record.usedPercent !== 'number' || !Number.isFinite(record.usedPercent)) return null
  const window: UsageWindow = {
    utilization: clamp(record.usedPercent),
    resetDate: typeof record.resetsAt === 'string' && Number.isFinite(Date.parse(record.resetsAt)) ? record.resetsAt : null,
  }
  const monthly = typeof record.period === 'string' && record.period.trim().toLowerCase() === 'monthly'
  const planType = typeof record.plan === 'string' && record.plan.trim() ? record.plan.trim() : null
  return monthly
    ? { weekly: null, monthly: window, planType }
    : { weekly: window, monthly: null, planType }
}

function mapWeekly(config: GrokBillingConfig): UsageWindow | null {
  const reported = config.creditUsagePercent
  if (typeof reported !== 'number' || !Number.isFinite(reported)) return null
  return { utilization: clamp(reported), resetDate: periodEnd(config) }
}

function mapMonthly(config: GrokBillingConfig): UsageWindow | null {
  const limit = money(config.monthlyLimit)
  const used = money(config.used)
  if (limit == null || used == null || limit <= 0) return null
  return { utilization: clamp((used / limit) * 100), resetDate: periodEnd(config) }
}

function periodEnd(config: GrokBillingConfig): string | null {
  const raw = config.currentPeriod?.end ?? config.billingPeriodEnd
  if (!raw || !Number.isFinite(Date.parse(raw))) return null
  return raw
}

function money(value: GrokMoneyVal | undefined): number | null {
  const raw = value?.val
  const num = typeof raw === 'string' ? Number.parseFloat(raw) : raw
  return typeof num === 'number' && Number.isFinite(num) ? num : null
}

function clamp(value: number): number {
  return Math.min(100, Math.max(0, value))
}
