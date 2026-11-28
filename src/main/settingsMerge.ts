import type { DisplayLayout } from './displayLayouts'
import { normalizeManualQuotas, type ManualQuotasSettings } from '../shared/manualQuotas'

// 設定の型・既定値・旧形式からの移行。ファイルの読み書き（Electron の app に依存）は settings.ts に残し、
// ここは Electron に依存しないのでテストから直接読み込める。

export type ViewMode = 'compact' | 'detail' | 'ultra'

export type UltraPosition = 'top-left' | 'top-center' | 'top-right'

export interface Settings {
  token: string
  orgUuid?: string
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
    // deprecated (migration用、削除しない)
    show7d?: boolean
    showOauth?: boolean
    showOpus?: boolean
    showSonnet?: boolean
  }
  window: {
    opacity: number        // 10〜100
    alwaysOnTop: boolean
    clickThrough?: boolean  // バー部分をクリックスルーするか
    compactX?: number
    compactY?: number
    detailX?: number
    detailY?: number
    ultraPosition?: UltraPosition
    /** ディスプレイの接続構成ごとの表示モード・位置（キーは displaySignature） */
    layouts?: Record<string, DisplayLayout>
  }
  alerts: Record<string, number | undefined> & {
    five_hour?: number
    extra_usage?: number
  }
  pace: {
    workHoursOnly: boolean
    workDayStart: number   // 0-23
    workDayEnd: number     // 0-23
    excludeWeekends: boolean
  }
  betaProviders?: {
    copilot?: { enabled: boolean }
  }
  codex?: {
    enabled: boolean
    /**
     * 追加クレジットバーの目安上限。Codex は残高しか返さず分母が無いので、
     * この値を仮の分母にして「そこからどれだけ減ったか」を塗る。
     */
    creditGaugeMax?: number
  }
  /** Antigravity（Gemini）・Grok の利用枠。公式画面から手入力した観測値（自動取得はしない） */
  manualQuotas: ManualQuotasSettings
  /** cc-pace-meter: 5h枠の推定上限のキャリブレーション結果（直近の信頼できる値を永続化） */
  ccPaceCalibration?: {
    estimatedLimitTokens: number
    estimatedLimitUsd?: number
    /** クロスブロックでブレンドした回数（ブートストラップ分含む、EMAウォームアップ用） */
    sampleCount?: number
    /** 直近のクロスブロック更新で使用した resetsAt（ブロック切り替え検知用） */
    lastResetsAt?: string
    updatedAt: string
  }
}

/** 追加クレジットの目安上限の既定値 */
export const DEFAULT_CREDIT_GAUGE_MAX = 1000

/** 既定の設定。呼び出しごとに新しいオブジェクトを返す（入れ子のオブジェクトを呼び出し側で書き換えても既定値が変わらない） */
export function createDefaultSettings(): Settings {
  return {
    token: '',
    launchAtLogin: false,
    autoUpdate: true,
    updateIntervalMinutes: 10,
    viewMode: 'compact',
    language: 'auto',
    theme: 'auto',
    tray: {
      show5h: true,
      showExtra: false,
      showFields: {
        seven_day: true,
        seven_day_oauth_apps: false,
        seven_day_opus: false,
        seven_day_sonnet: false,
        seven_day_cowork: false,
        seven_day_omelette: false,
        iguana_necktie: false,
        omelette_promotional: false,
      },
      showCodexPrimary: true,
      showCodexSecondary: true,
      showCodexCredits: true,
    },
    window: {
      opacity: 90,
      alwaysOnTop: true,
      clickThrough: true,
    },
    alerts: {},
    pace: {
      workHoursOnly: false,
      workDayStart: 5,
      workDayEnd: 22,
      excludeWeekends: true,
    },
    codex: { enabled: false, creditGaugeMax: DEFAULT_CREDIT_GAUGE_MAX },
    manualQuotas: normalizeManualQuotas(undefined),
  }
}

/**
 * 保存済みの settings.json（旧版の形式を含む）を現在の Settings にそろえる。
 * 知らないキーも残す（新しい版で保存した設定を旧版で開き直しても消えないように）。
 */
export function mergeLoadedSettings(raw: unknown): Settings {
  const defaults = createDefaultSettings()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const saved = raw as Record<string, any>
  const merged: Settings = {
    ...defaults,
    ...saved,
    tray:   { ...defaults.tray,   ...(saved.tray   ?? {}) },
    window: { ...defaults.window, ...(saved.window ?? {}) },
    alerts: { ...defaults.alerts, ...(saved.alerts ?? {}) },
    pace:   { ...defaults.pace,   ...(saved.pace   ?? {}) },
    codex:  { ...defaults.codex!, ...(saved.codex  ?? {}) },
    manualQuotas: normalizeManualQuotas(saved.manualQuotas),
  }
  // 旧フォーマットからの移行
  if (!saved.tray?.showFields) {
    const t = saved.tray ?? {}
    merged.tray.showFields = {
      seven_day: t.show7d ?? true,
      seven_day_oauth_apps: t.showOauth ?? false,
      seven_day_opus: t.showOpus ?? false,
      seven_day_sonnet: t.showSonnet ?? false,
      seven_day_cowork: false,
      seven_day_omelette: false,
      iguana_necktie: false,
      omelette_promotional: false,
    }
  }
  // v1.0: Codex はβプロバイダーから正式プロバイダー設定へ移行する。
  if (!saved.codex && saved.betaProviders?.codex) merged.codex = { ...merged.codex!, ...saved.betaProviders.codex }
  return merged
}
