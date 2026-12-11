import type { AntigravityUsageData, GrokUsageData } from '../shared/usageProviders'

const BASE = 'https://api.anthropic.com'
const BETA_HEADER = 'oauth-2025-04-20'

export interface UsageEntry {
  utilization: number
  resets_at: string | null
}

export interface ExtraUsage {
  is_enabled: boolean
  monthly_limit: number
  used_credits: number
  utilization: number | null
  currency?: string
}

export interface UsageData {
  five_hour: UsageEntry | null
  seven_day: UsageEntry | null
  seven_day_oauth_apps: UsageEntry | null
  seven_day_opus: UsageEntry | null
  seven_day_fable: UsageEntry | null
  seven_day_sonnet: UsageEntry | null
  seven_day_cowork: UsageEntry | null
  seven_day_omelette: UsageEntry | null
  iguana_necktie: UsageEntry | null
  omelette_promotional: UsageEntry | null
  cinder_cove: UsageEntry | null
  tangelo: UsageEntry | null
  nimbus_quill: UsageEntry | null
  amber_ladder: UsageEntry | null
  extra_usage: ExtraUsage | null
}

export interface ProfileData {
  account: {
    display_name: string
    email: string
    has_claude_max: boolean
    has_claude_pro: boolean
  }
  organization: {
    uuid: string
    name: string
    rate_limit_tier: string
  }
}

/** APIエラー（429かどうか判別できる） */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message)
    this.name = 'ApiError'
  }
  get isRateLimit(): boolean { return this.status === 429 }
}

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'anthropic-beta': BETA_HEADER,
    'Content-Type': 'application/json'
  }
}

export async function fetchUsage(token: string): Promise<UsageData> {
  const res = await fetch(`${BASE}/api/oauth/usage`, { headers: headers(token) })
  if (!res.ok) throw new ApiError(`Usage API ${res.status}: ${await res.text()}`, res.status)
  return res.json() as Promise<UsageData>
}


export async function fetchProfile(token: string): Promise<ProfileData> {
  const res = await fetch(`${BASE}/api/oauth/profile`, { headers: headers(token) })
  if (!res.ok) throw new ApiError(`Profile API ${res.status}: ${await res.text()}`, res.status)
  return res.json() as Promise<ProfileData>
}

// ---- Beta Providers ----

export interface CopilotUsageData {
  used: number
  limit: number
  utilization: number
  resetDate: string | null
  planType: string
  /** True when the primary AI-credit quota is unlimited. */
  unlimited?: boolean
}

export type { GrokUsageData, AntigravityUsageData } from '../shared/usageProviders'

export interface CodexUsageData {
  used: number
  limit: number
  utilization: number      // 7d secondary window
  resetDate: string | null
  unit: string
  fiveHourUtilization: number | null      // 5h primary window
  fiveHourResetDate: string | null
  primaryWindowMinutes: number | null
  secondaryWindowMinutes: number | null
  planType: string | null
  /** 購入済み追加クレジットの残高。unlimited 時や未提供時は null */
  creditBalance: number | null
  creditsUnlimited: boolean
  hasCredits: boolean
  pace: import('./codexPaceMeter').CodexPaceData | null
  rateLimitResetCreditsAvailable: number | null
}

export interface BetaProvidersData {
  copilot: CopilotUsageData | null
  codex: CodexUsageData | null
  grok: GrokUsageData | null
  agy: AntigravityUsageData | null
}
