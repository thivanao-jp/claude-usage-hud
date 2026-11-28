import type { BetaProvidersData, UsageData } from './claudeApi'
import type { CcPaceData } from './ccPaceMeter'
import {
  evaluateManualQuotas,
  type EvaluatedManualWindow,
  type ManualQuotasSettings,
} from '../shared/manualQuotas'

export interface LocalUsagePayloadInput {
  usage: UsageData | null
  lastUpdated: string | null
  beta: BetaProvidersData
  claudePace: CcPaceData
  /** Antigravity / Grok の手入力値。省略時は両方 null（無効）として出す */
  manualQuotas?: ManualQuotasSettings | null
  generatedAt?: string
}

/** 手入力した1つの枠。数値は公式画面の値（entered_percent と basis）と、そこから換算した使用率・残りを並べる */
function serializeManualWindow(w: EvaluatedManualWindow): Record<string, unknown> {
  return {
    key: w.key,
    kind: w.kind,
    window_minutes: w.windowMinutes,
    source: w.source,
    status: w.status,
    issues: w.issues,
    basis: w.basis,
    entered_percent: w.enteredPercent,
    used_percent: w.usedPercent,
    remaining_percent: w.remainingPercent,
    resets_at: w.resetsAt,
    observed_at: w.observedAt,
    observed_age_seconds: w.observedAgeMs === null ? null : Math.floor(w.observedAgeMs / 1000),
    stale_after_seconds: Math.floor(w.staleAfterMs / 1000),
    show_in_hud: w.showInHud,
  }
}

/** providers.antigravity / providers.grok。無効なら null（codex と同じ扱い） */
export function buildManualProviders(
  manualQuotas: ManualQuotasSettings | null | undefined,
  nowMs: number,
): { antigravity: Record<string, unknown> | null; grok: Record<string, unknown> | null } {
  const evaluated = evaluateManualQuotas(manualQuotas, nowMs)
  return {
    antigravity: evaluated.antigravity ? {
      source: 'manual',
      groups: evaluated.antigravity.groups.map(g => ({
        id: g.id,
        name: g.name,
        windows: g.windows.map(serializeManualWindow),
      })),
    } : null,
    grok: evaluated.grok ? {
      source: 'manual',
      contract: evaluated.grok.contract,
      // 同じ週次枠を使う別製品。['cursor'] なら Cursor 側の値を足さない。null は未確認
      shared_with: evaluated.grok.sharedWith,
      windows: [serializeManualWindow(evaluated.grok.window)],
    } : null,
  }
}

/** v1互換フィールドを維持しつつ、provider別の正規形を返す。 */
export function buildLocalUsagePayload(input: LocalUsagePayloadInput): Record<string, unknown> {
  const { usage, lastUpdated, beta, claudePace } = input
  const generatedAt = input.generatedAt ?? new Date().toISOString()
  const manual = buildManualProviders(input.manualQuotas, Date.parse(generatedAt))
  return {
    schema_version: 2,
    generated_at: generatedAt,
    five_hour: usage?.five_hour ?? null,
    seven_day: usage?.seven_day ?? null,
    extra_usage: usage?.extra_usage ?? null,
    last_updated: lastUpdated,
    beta,
    providers: {
      claude: {
        five_hour: usage?.five_hour ?? null,
        seven_day: usage?.seven_day ?? null,
        extra_usage: usage?.extra_usage ?? null,
        last_updated: lastUpdated,
        pace: claudePace,
      },
      codex: beta.codex ? { usage: beta.codex, pace: beta.codex.pace } : null,
      copilot: beta.copilot ? { usage: beta.copilot } : null,
      antigravity: manual.antigravity,
      grok: manual.grok,
    },
    claude_code_pace: claudePace,
    cc_pace: claudePace,
  }
}
