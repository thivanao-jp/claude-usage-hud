import type { AntigravityUsageData, GrokUsageData } from '../../shared/usageProviders'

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
    name: string
    rate_limit_tier: string
  }
}

export type ViewMode = 'compact' | 'detail' | 'ultra'

export type UltraPosition = 'top-left' | 'top-center' | 'top-right'

export interface Settings {
  token: string
  launchAtLogin: boolean
  autoUpdate: boolean
  updateIntervalMinutes: number
  viewMode: ViewMode
  language: 'auto' | 'en' | 'ja'
  theme: 'auto' | 'dark' | 'light'
  tray: {
    show5h: boolean
    showExtra: boolean
    showFields: Record<string, boolean>  // key = WeeklyFieldDef.key
    showCodexPrimary?: boolean
    showCodexSecondary?: boolean
    showCodexCredits?: boolean
    showGrokWeekly?: boolean
    showGrokMonthly?: boolean
    showAgy5h?: boolean
    showAgyWeekly?: boolean
    // deprecated (migration用、削除しない)
    show7d?: boolean
    showOauth?: boolean
    showOpus?: boolean
    showSonnet?: boolean
  }
  window: {
    opacity: number
    alwaysOnTop: boolean
    clickThrough?: boolean
    /** Ultra: hide and click through while the pointer is over the window. Missing means ON. */
    ultraHoverHide?: boolean
    compactX?: number
    compactY?: number
    detailX?: number
    detailY?: number
    ultraPosition?: UltraPosition
  }
  alerts: Record<string, number | undefined> & {
    five_hour?: number
    extra_usage?: number
  }
  pace: {
    workHoursOnly: boolean
    workDayStart: number
    workDayEnd: number
    excludeWeekends: boolean
  }
  betaProviders?: {
    copilot?: { enabled: boolean }
    grok?: { enabled: boolean }
    agy?: { enabled: boolean }
  }
  codex?: {
    enabled: boolean
    /**
     * 追加クレジットバーの目安上限。Codex は残高しか返さず分母が無いので、
     * この値を仮の分母にして「そこからどれだけ減ったか」を塗る。
     */
    creditGaugeMax?: number
  }
}

// ---- Beta Providers ----

export interface CopilotUsageData {
  used: number
  limit: number
  utilization: number
  resetDate: string | null
  planType: string
  unlimited?: boolean
}

export type { GrokUsageData, AntigravityUsageData } from '../../shared/usageProviders'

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
  pace: CodexPaceData | null
  rateLimitResetCreditsAvailable: number | null
}

export interface CodexPaceData {
  provider: 'codex'
  source: 'codex-rate-limit-delta'
  available: boolean
  burnRatePercentPerMin: number | null
  minutesToLimit: number | null
  minutesToReset: number | null
  sampleWindowMinutes: number | null
  sampleCount: number
}

export interface BetaProvidersData {
  copilot: CopilotUsageData | null
  codex: CodexUsageData | null
  grok: GrokUsageData | null
  agy: AntigravityUsageData | null
}

// ---- cc-pace-meter (ローカルJSONLベースのバーンレート) ----

export interface CcPaceData {
  provider: 'claude'
  source: 'claude-code-jsonl'
  available: boolean
  paceTokensInBlock: number | null
  burnRatePerMin: number | null
  burnRateCostPerMin: number | null
  minutesToLimit: number | null
  minutesToReset: number | null
  estimatedLimitTokens: number | null
  estimatedLimitUsd: number | null
  calibratedNow: boolean
  sampleCount: number
  pricingCatalog: {
    source: 'bundled' | 'cache' | 'remote' | 'override'
    updatedAt: string
    reference: string
  }
  pricingFallbackModels: string[]
  unpricedModels: string[]
}

// ---- モデル単価表(設定画面表示用) ----

export interface PricingCatalogModelEntry {
  id: string
  input: number
  output: number
  cacheWrite5m: number
  cacheWrite1h: number
  cacheRead: number
  longContext?: {
    overPromptTokens: number
    input: number
    output: number
    cacheWrite5m: number
    cacheWrite1h: number
    cacheRead: number
  }
}

export interface PricingCatalogSnapshot {
  status: {
    source: 'bundled' | 'cache' | 'remote' | 'override'
    updatedAt: string
    reference: string
  }
  models: PricingCatalogModelEntry[]
}

export interface HistoryRow {
  recorded_at: string
  five_hour: number | null
  seven_day: number | null
  seven_day_oauth_apps: number | null
  seven_day_opus: number | null
  seven_day_fable: number | null
  seven_day_sonnet: number | null
  seven_day_cowork: number | null
  seven_day_omelette: number | null
  iguana_necktie: number | null
  omelette_promotional: number | null
  cinder_cove: number | null
  tangelo: number | null
  nimbus_quill: number | null
  amber_ladder: number | null
  extra_usage: number | null
}

declare global {
  interface Window {
    api: {
      getUsage: () => Promise<{ usage: UsageData | null; profile: ProfileData | null }>
      getHistory: (days: number) => Promise<HistoryRow[]>
      getSettings: () => Promise<Settings>
      saveSettings: (s: Settings) => Promise<void>
      setViewMode: (mode: string) => Promise<void>
      refresh: () => Promise<void>
      openSettings: () => Promise<void>
      closeHud: () => Promise<void>
      autoDetectToken: () => Promise<string | null>
      openExternal: (url: string) => Promise<void>
      showLoginWindow: () => Promise<void>
      hideLoginWindow: () => Promise<void>
      getLoginStatus: () => Promise<'logged-in' | 'logged-out' | 'unknown'>
      onUsageUpdate: (cb: (data: {
        usage: UsageData
        profile: ProfileData
        lastSuccessAt: string | null
        isStale: boolean
        beta?: BetaProvidersData
        ccPace?: CcPaceData
      }) => void) => () => void
      onModeChanged: (cb: (mode: string) => void) => () => void
      onLoginStatusChanged: (cb: (status: 'logged-in' | 'logged-out' | 'unknown') => void) => () => void
      onSettingsChanged: (cb: (s: Settings) => void) => () => void
      getAppVersion: () => Promise<string>
      checkForUpdates: () => Promise<void>
      installUpdate: () => Promise<void>
      onUpdateStatus: (cb: (status: UpdateStatus) => void) => () => void
      getPricingCatalog: () => Promise<PricingCatalogSnapshot>
      refreshPricingCatalog: () => Promise<PricingCatalogSnapshot>
      onPricingCatalogUpdated: (cb: (snapshot: PricingCatalogSnapshot) => void) => () => void
      setIgnoreMouseEvents: (ignore: boolean) => void
      setWindowOpacity: (opacity: number) => void
      sampleUltraHover: () => void
      // cc-pace-meter
      getCcPaceData: () => Promise<CcPaceData>
      // Beta providers
      getBetaData: () => Promise<BetaProvidersData>
      getCopilotLoginStatus: () => Promise<'logged-in' | 'logged-out' | 'unknown'>
      getGrokLoginStatus: () => Promise<'logged-in' | 'logged-out' | 'unknown'>
      getAgyLoginStatus: () => Promise<'logged-in' | 'logged-out' | 'unknown'>
      getCodexLoginStatus: () => Promise<'logged-in' | 'logged-out' | 'unknown'>
      showCopilotLoginWindow: () => Promise<void>
      hideCopilotLoginWindow: () => Promise<void>
      getCodexAuthState: () => Promise<import('../../shared/codexAuth').CodexAuthState>
      onCodexAuthStateChanged: (cb: (state: import('../../shared/codexAuth').CodexAuthState) => void) => () => void
      showCodexLoginWindow: () => Promise<import('../../shared/codexAuth').CodexAuthState>
      hideCodexLoginWindow: () => Promise<void>
      // Debug only: sets arbitrary usage/beta/ccPace values for local testing & screenshots.
      // No-ops (returns { ok: false }) in packaged builds.
      debugSetMockUsage: (payload: {
        usage?: Partial<UsageData>
        profile?: ProfileData
        beta?: BetaProvidersData
        ccPace?: CcPaceData
      }) => Promise<{ ok: boolean; error?: string }>
    }
  }
}

export type UpdateState = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'

export interface UpdateStatus {
  state: UpdateState
  version?: string
  percent?: number
  message?: string
}
