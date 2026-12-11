/** Shared Grok / Antigravity usage shapes. Codex and Copilot stay beside these on BetaProvidersData. */

export interface UsageWindow {
  utilization: number
  resetDate: string | null
}

export type GrokUsageStatus = 'ok' | 'signed-out' | 'expired' | 'unavailable' | 'unsupported' | 'error'

export interface GrokUsageData {
  weekly: UsageWindow | null
  monthly: UsageWindow | null
  planType: string | null
  status: GrokUsageStatus
}

export type AntigravityUsageStatus =
  | 'ok'
  | 'signed-out'
  | 'locked'
  | 'cli-missing'
  | 'version'
  | 'disabled'
  | 'empty'
  | 'error'

export interface AntigravityUsageData {
  fiveHour: UsageWindow | null
  weekly: UsageWindow | null
  status: AntigravityUsageStatus
  /** agy --version text when status is 'version'. */
  version: string | null
}
