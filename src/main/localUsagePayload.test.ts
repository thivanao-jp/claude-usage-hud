import { describe, expect, it } from 'vitest'
import { buildLocalUsagePayload, type LocalUsagePayloadInput } from './localUsagePayload'
import type { BetaProvidersData, UsageData } from './claudeApi'
import type { CcPaceData } from './ccPaceMeter'
import { createDefaultManualQuotas, type ManualQuotasSettings } from '../shared/manualQuotas'

const claudePace = {
  provider: 'claude', source: 'claude-code-jsonl', available: true,
  paceTokensInBlock: 1, burnRatePerMin: 1, burnRateCostPerMin: 1,
  minutesToLimit: 1, minutesToReset: 1, estimatedLimitTokens: 1,
  estimatedLimitUsd: 1, calibratedNow: false, sampleCount: 1,
  pricingCatalog: { source: 'bundled', updatedAt: '2026-08-26', reference: 'test' },
  pricingFallbackModels: [], unpricedModels: [],
} satisfies CcPaceData

const sampleBeta = {
  copilot: null,
  codex: {
    used: 52, limit: 100, utilization: 52, resetDate: '2026-12-01T00:00:00.000Z', unit: '7d',
    fiveHourUtilization: 35, fiveHourResetDate: '2026-11-29T05:00:00.000Z',
    primaryWindowMinutes: 300, secondaryWindowMinutes: 10080, planType: 'plus',
    creditBalance: 0, creditsUnlimited: false, hasCredits: false, rateLimitResetCreditsAvailable: null,
    pace: { provider: 'codex', source: 'codex-rate-limit-delta', available: false, burnRatePercentPerMin: null, minutesToLimit: null, minutesToReset: null, sampleWindowMinutes: null, sampleCount: 0 },
  },
} as BetaProvidersData

const sampleUsage = {
  five_hour: { utilization: 62, resets_at: '2026-11-29T04:48:00.000Z' },
  seven_day: { utilization: 41, resets_at: '2026-12-02T07:48:00.000Z' },
  extra_usage: null,
} as unknown as UsageData

/**
 * v1.2.7（7c2fcc7）の buildLocalUsagePayload をそのまま写したもの。
 * 手入力枠を追加しても、既存の利用者（check_usage.py・外部の定期判定など）が読むキーが変わらないことを比べる。
 */
function v127Payload(input: LocalUsagePayloadInput): Record<string, unknown> {
  const { usage, lastUpdated, beta, claudePace: pace } = input
  return {
    schema_version: 2,
    generated_at: input.generatedAt ?? new Date().toISOString(),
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
        pace,
      },
      codex: beta.codex ? { usage: beta.codex, pace: beta.codex.pace } : null,
      copilot: beta.copilot ? { usage: beta.copilot } : null,
    },
    claude_code_pace: pace,
    cc_pace: pace,
  }
}

function manualSample(): ManualQuotasSettings {
  const q = createDefaultManualQuotas()
  q.antigravity.enabled = true
  q.antigravity.groups[0].windows = [
    { kind: '5h', showInHud: true, observation: { state: 'value', basis: 'remaining', percent: 68.7, resetsAt: '2026-11-29T05:05:00.000Z', observedAt: '2026-11-29T02:45:00.000Z' } },
    { kind: 'weekly', showInHud: false, observation: { state: 'value', basis: 'remaining', percent: 101, resetsAt: null, observedAt: '2026-11-29T02:45:00.000Z' } },
  ]
  q.antigravity.groups[1].windows = [{ kind: 'weekly', showInHud: true, observation: null }]
  q.grok.enabled = true
  q.grok.contract = 'x-subscription'
  q.grok.window = { kind: 'weekly', showInHud: true, observation: { state: 'value', basis: 'used', percent: 42, resetsAt: '2026-11-29T02:59:00.000Z', observedAt: '2026-11-28T20:00:00.000Z' } }
  return q
}

const baseInput: LocalUsagePayloadInput = {
  usage: sampleUsage,
  lastUpdated: '2026-11-29T02:59:50.000Z',
  beta: sampleBeta,
  claudePace,
  generatedAt: '2026-11-29T03:00:00.000Z',
}

describe('local usage API contract', () => {
  it('keeps Claude Code and Codex pace in separate provider namespaces', () => {
    const codexPace = {
      provider: 'codex', source: 'codex-rate-limit-delta', available: true,
    }
    const beta = {
      copilot: null,
      codex: { pace: codexPace },
    } as BetaProvidersData

    const payload = buildLocalUsagePayload({
      usage: { five_hour: { utilization: 10, resets_at: null } } as UsageData,
      lastUpdated: '2026-08-26T00:00:00.000Z',
      beta,
      claudePace,
      generatedAt: '2026-08-26T00:00:01.000Z',
    }) as any

    expect(payload.schema_version).toBe(2)
    expect(payload.cc_pace.provider).toBe('claude')
    expect(payload.claude_code_pace.source).toBe('claude-code-jsonl')
    expect(payload.providers.claude.pace.provider).toBe('claude')
    expect(payload.providers.codex.pace.provider).toBe('codex')
    expect(payload.providers.codex.pace.source).toBe('codex-rate-limit-delta')
  })

  it('returns exactly the v1.2.7 fields, plus antigravity/grok as null, when the manual quotas are off', () => {
    for (const manualQuotas of [undefined, null, createDefaultManualQuotas()]) {
      const payload = buildLocalUsagePayload({ ...baseInput, manualQuotas }) as any
      const legacy = v127Payload(baseInput) as any
      const { antigravity, grok, ...providers } = payload.providers
      expect(antigravity).toBeNull()
      expect(grok).toBeNull()
      expect({ ...payload, providers }).toEqual(legacy)
    }
  })

  it('adds manual quotas without changing any v1.2.7 field', () => {
    const payload = buildLocalUsagePayload({ ...baseInput, manualQuotas: manualSample() }) as any
    const legacy = v127Payload(baseInput) as any
    const { antigravity: _a, grok: _g, ...providers } = payload.providers
    expect({ ...payload, providers }).toEqual(legacy)
    // check_usage.py（examples/claude-code）が読むキー
    expect(payload.five_hour).toEqual({ utilization: 62, resets_at: '2026-11-29T04:48:00.000Z' })
    expect(payload.last_updated).toBe('2026-11-29T02:59:50.000Z')
  })

  it('serializes each manual window with its source, status and both percentages', () => {
    const payload = buildLocalUsagePayload({ ...baseInput, manualQuotas: manualSample() }) as any
    const ag = payload.providers.antigravity
    expect(ag.source).toBe('manual')
    expect(ag.groups.map((g: any) => g.id)).toEqual(['gemini', 'claude-gpt'])
    expect(ag.groups[0].windows[0]).toEqual({
      key: 'antigravity:gemini:5h',
      kind: '5h',
      window_minutes: 300,
      source: 'manual',
      status: 'ok',
      issues: [],
      basis: 'remaining',
      entered_percent: 68.7,
      used_percent: 31.3,
      remaining_percent: 68.7,
      resets_at: '2026-11-29T05:05:00.000Z',
      observed_at: '2026-11-29T02:45:00.000Z',
      observed_age_seconds: 900,
      stale_after_seconds: 3600,
      show_in_hud: true,
    })
    // HUD に出さない枠も API には残し、範囲外の値は異常として数値を出さない
    expect(ag.groups[0].windows[1]).toMatchObject({ kind: 'weekly', show_in_hud: false, status: 'invalid', issues: ['percent_out_of_range'], entered_percent: 101, used_percent: null, remaining_percent: null })
    expect(ag.groups[1].windows).toEqual([expect.objectContaining({ kind: 'weekly', status: 'missing', basis: null, observed_at: null, observed_age_seconds: null })])
  })

  it('marks the Grok pool shared with Cursor and drops values whose reset has passed', () => {
    const payload = buildLocalUsagePayload({ ...baseInput, manualQuotas: manualSample() }) as any
    expect(payload.providers.grok).toMatchObject({ source: 'manual', contract: 'x-subscription', shared_with: ['cursor'] })
    expect(payload.providers.grok.windows).toHaveLength(1)
    expect(payload.providers.grok.windows[0]).toMatchObject({ status: 'expired', entered_percent: 42, basis: 'used', used_percent: null, remaining_percent: null })
    // Cursor を別の provider として二重に出さない
    expect(payload.providers.cursor).toBeUndefined()

    const unconfirmed = manualSample()
    unconfirmed.grok.contract = 'unconfirmed'
    const p2 = buildLocalUsagePayload({ ...baseInput, manualQuotas: unconfirmed }) as any
    expect(p2.providers.grok.shared_with).toBeNull()
  })
})
