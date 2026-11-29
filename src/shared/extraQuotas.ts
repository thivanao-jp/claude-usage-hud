// Gemini（Antigravity CLI の通知）と Grok（公式の使用量表示の取り込み）の状態。
// どちらも「取得済み / 期限切れ / 未取得」を区別して HUD と設定画面に出す。

export type QuotaState = 'ok' | 'expired' | 'missing'

export interface QuotaBar {
  /** 使用率（0〜100）。HUD の他のバーと同じく「使った割合」で表す */
  used: number
  /** 次のリセット。満杯（未使用）で予定が無いときは null */
  reset: string | null
}

export interface GeminiStatus {
  state: QuotaState
  /** CLI から最後に通知を受けた時刻（ms）。一度も受けていなければ null */
  receivedAt: number | null
  fiveHour: QuotaBar | null
  weekly: QuotaBar | null
}

export interface GrokStatus {
  state: QuotaState
  /** 取り込んだ時刻（ms） */
  observedAt: number | null
  source: 'image' | 'text' | null
  weekly: QuotaBar | null
}

export interface ExtraQuotas {
  gemini: GeminiStatus | null
  grok: GrokStatus | null
}

export interface ExtraQuotaInfo {
  /** Antigravity CLI の statusLine に設定するコマンド（macOS のみ） */
  antigravityCommand: string | null
  /** Grok の取り込みに対応しているか（macOS のみ） */
  grokImport: boolean
}

export type GrokImportResult =
  | { ok: true; status: GrokStatus }
  | { ok: false; error: string }
