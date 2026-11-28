import { describe, expect, it } from 'vitest'
import {
  compactLabel,
  convertPercent,
  countHudWindows,
  createDefaultManualQuotas,
  evaluateManualQuotas,
  evaluateObservation,
  formatPercentExact,
  formatPercentShort,
  groupShortNames,
  grokSharedWith,
  hasEnabledManualQuotas,
  MAX_GROUPS,
  normalizeManualQuotas,
  ultraLabel,
  type ManualObservation,
  type ManualQuotasSettings,
} from './manualQuotas'

const NOW = Date.parse('2026-11-29T03:00:00.000Z')
const minutes = (n: number) => n * 60_000
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString()

function obs(partial: Partial<ManualObservation>): ManualObservation {
  return { state: 'value', basis: 'remaining', percent: 50, resetsAt: null, observedAt: iso(-minutes(5)), ...partial }
}

function enabledSample(): ManualQuotasSettings {
  const q = createDefaultManualQuotas()
  q.antigravity.enabled = true
  q.antigravity.groups[0].windows = [
    { kind: '5h', showInHud: true, observation: obs({ percent: 68.7, resetsAt: iso(minutes(125)) }) },
    { kind: 'weekly', showInHud: true, observation: obs({ percent: 97, resetsAt: iso(minutes(6 * 1440)) }) },
  ]
  q.antigravity.groups[1].windows = [
    { kind: '5h', showInHud: false, observation: null },
    { kind: 'weekly', showInHud: true, observation: obs({ state: 'unknown', percent: null }) },
  ]
  q.grok.enabled = true
  q.grok.contract = 'x-subscription'
  q.grok.window = { kind: 'weekly', showInHud: true, observation: obs({ basis: 'used', percent: 42, resetsAt: iso(minutes(4 * 1440)) }) }
  return q
}

describe('default manual quota settings', () => {
  it('starts disabled with the model groups shown by the Antigravity CLI /usage panel', () => {
    const q = createDefaultManualQuotas()
    expect(q.version).toBe(1)
    expect(q.antigravity.enabled).toBe(false)
    expect(q.grok.enabled).toBe(false)
    expect(q.grok.contract).toBe('unconfirmed')
    expect(q.antigravity.groups.map(g => [g.id, g.name, g.windows.map(w => w.kind)])).toEqual([
      ['gemini', 'Gemini models', ['5h', 'weekly']],
      ['claude-gpt', 'Claude and GPT models', ['5h', 'weekly']],
    ])
    expect(q.grok.window).toEqual({ kind: 'weekly', showInHud: true, observation: null })
    expect(hasEnabledManualQuotas(q)).toBe(false)
    expect(countHudWindows(q)).toBe(0)
  })
})

describe('normalizeManualQuotas (old or broken settings)', () => {
  it.each([undefined, null, 1, 'x', [], { antigravity: 'x', grok: 3 }])('falls back to defaults for %j', raw => {
    expect(normalizeManualQuotas(raw)).toEqual(createDefaultManualQuotas())
  })

  it('keeps entered values, including out-of-range numbers, so the HUD can flag them', () => {
    const q = normalizeManualQuotas({
      antigravity: {
        enabled: true,
        groups: [{ id: 'g', name: ' Gemini ', windows: [{ kind: 'weekly', observation: { basis: 'remaining', percent: 120, observedAt: 'not a date' } }] }],
      },
    })
    const w = q.antigravity.groups[0].windows[0]
    expect(q.antigravity.groups[0].name).toBe('Gemini')
    expect(w).toEqual({ kind: 'weekly', showInHud: true, observation: { state: 'value', basis: 'remaining', percent: 120, resetsAt: null, observedAt: 'not a date' } })
  })

  it('repairs types: numeric strings, NaN, unknown kinds, duplicate kinds and ids', () => {
    const q = normalizeManualQuotas({
      antigravity: {
        enabled: 'yes', // not a boolean → disabled
        groups: [
          { id: 'dup', name: 'A', windows: [{ kind: 'weekly', observation: { percent: '12.5' } }, { kind: 'weekly', observation: { percent: 99 } }, { kind: 'monthly' }] },
          { id: 'dup', name: '', windows: [{ kind: '5h', observation: { percent: Number.NaN, basis: 'bogus' } }] },
          'not a group',
          { name: 'no windows key' },
          { id: 'empty', name: 'E', windows: [] },
        ],
      },
      grok: { enabled: true, contract: 'family', window: { kind: '5h', showInHud: false, observation: { basis: 'nope', percent: 3 } } },
    })
    expect(q.antigravity.enabled).toBe(false)
    expect(q.antigravity.groups.map(g => g.id)).toEqual(['dup', 'dup-2', 'group-3', 'empty'])
    expect(q.antigravity.groups[0].windows).toHaveLength(1)
    expect(q.antigravity.groups[0].windows[0].observation?.percent).toBe(12.5)
    expect(q.antigravity.groups[1].name).toBe('Group 2')
    expect(q.antigravity.groups[1].windows[0].observation).toMatchObject({ percent: null, basis: 'remaining' })
    expect(q.antigravity.groups[2].windows.map(w => w.kind)).toEqual(['5h', 'weekly'])
    expect(q.antigravity.groups[3].windows).toEqual([])
    // Grok は週次枠だけ。基準の既定は Grok の画面に合わせて「使用済み」
    expect(q.grok).toEqual({ enabled: true, contract: 'unconfirmed', window: { kind: 'weekly', showInHud: false, observation: { state: 'value', basis: 'used', percent: 3, resetsAt: null, observedAt: null } } })
  })

  it('caps the number of groups and the short name length', () => {
    const groups = Array.from({ length: MAX_GROUPS + 3 }, (_, i) => ({ id: `g${i}`, name: `G${i}`, shortName: '🍙🍙🍙🍙', windows: [] }))
    const q = normalizeManualQuotas({ antigravity: { enabled: true, groups } })
    expect(q.antigravity.groups).toHaveLength(MAX_GROUPS)
    expect(q.antigravity.groups[0].shortName).toBe('🍙🍙🍙')
  })
})

describe('used / remaining conversion', () => {
  it.each([
    [68.7, 'remaining', 31.3, 68.7],
    [35, 'used', 35, 65],
    [0, 'remaining', 100, 0],
    [100, 'remaining', 0, 100],
    [0, 'used', 0, 100],
    [100, 'used', 100, 0],
    [33.33, 'remaining', 66.67, 33.33],
  ] as const)('%s%% %s → used %s / remaining %s', (percent, basis, used, remaining) => {
    expect(convertPercent(percent, basis)).toEqual({ usedPercent: used, remainingPercent: remaining })
  })
})

describe('evaluateObservation', () => {
  it('treats a window without an observation as missing', () => {
    expect(evaluateObservation('5h', null, NOW)).toMatchObject({ status: 'missing', usedPercent: null, remainingPercent: null, observedAgeMs: null })
  })

  it('returns used and remaining percentages for a fresh value', () => {
    const r = evaluateObservation('5h', obs({ percent: 68.7, resetsAt: iso(minutes(120)) }), NOW)
    expect(r).toMatchObject({ status: 'ok', issues: [], basis: 'remaining', enteredPercent: 68.7, usedPercent: 31.3, remainingPercent: 68.7, observedAgeMs: minutes(5) })
  })

  it('accepts 0 and 100 as normal values and rejects values outside 0-100', () => {
    expect(evaluateObservation('weekly', obs({ percent: 0 }), NOW).status).toBe('ok')
    expect(evaluateObservation('weekly', obs({ percent: 100 }), NOW).status).toBe('ok')
    for (const percent of [-0.01, 100.01, 101]) {
      const r = evaluateObservation('weekly', obs({ percent }), NOW)
      expect(r).toMatchObject({ status: 'invalid', issues: ['percent_out_of_range'], usedPercent: null, enteredPercent: percent })
    }
  })

  it('distinguishes "no number entered" from "marked unknown"', () => {
    expect(evaluateObservation('weekly', obs({ percent: null }), NOW)).toMatchObject({ status: 'missing', issues: ['percent_missing'] })
    const unknown = evaluateObservation('weekly', obs({ state: 'unknown', percent: 40 }), NOW)
    expect(unknown).toMatchObject({ status: 'unknown', usedPercent: null, remainingPercent: null, enteredPercent: null })
  })

  it('stops treating a value as current once its reset time has passed (no estimate after reset)', () => {
    const r = evaluateObservation('5h', obs({ percent: 20, observedAt: iso(-minutes(40)), resetsAt: iso(-minutes(1)) }), NOW)
    expect(r).toMatchObject({ status: 'expired', usedPercent: null, remainingPercent: null, enteredPercent: 20, basis: 'remaining' })
  })

  it('marks observations older than the window-specific threshold as stale', () => {
    expect(evaluateObservation('5h', obs({ observedAt: iso(-minutes(60)) }), NOW).status).toBe('ok')
    expect(evaluateObservation('5h', obs({ observedAt: iso(-minutes(61)) }), NOW)).toMatchObject({ status: 'stale', usedPercent: 50 })
    expect(evaluateObservation('weekly', obs({ observedAt: iso(-minutes(23 * 60)) }), NOW).status).toBe('ok')
    expect(evaluateObservation('weekly', obs({ observedAt: iso(-minutes(25 * 60)) }), NOW).status).toBe('stale')
  })

  it('keeps a value without a reset time current (Antigravity hides the reset time while quota is available)', () => {
    expect(evaluateObservation('weekly', obs({ resetsAt: null }), NOW)).toMatchObject({ status: 'ok', resetsAt: null })
  })

  it('flags broken or contradictory timestamps', () => {
    expect(evaluateObservation('weekly', obs({ observedAt: null }), NOW)).toMatchObject({ status: 'invalid', issues: ['observed_missing'] })
    expect(evaluateObservation('weekly', obs({ observedAt: 'yesterday-ish' }), NOW)).toMatchObject({ status: 'invalid', issues: ['observed_invalid'] })
    expect(evaluateObservation('weekly', obs({ resetsAt: 'soon' }), NOW)).toMatchObject({ status: 'invalid', issues: ['reset_invalid'] })
    expect(evaluateObservation('weekly', obs({ observedAt: iso(minutes(10)) }), NOW)).toMatchObject({ status: 'invalid', issues: ['observed_in_future'] })
    // 端末の時計のずれ（5分以内の未来）は許す
    expect(evaluateObservation('weekly', obs({ observedAt: iso(minutes(4)) }), NOW)).toMatchObject({ status: 'ok', observedAgeMs: 0 })
    expect(evaluateObservation('weekly', obs({ observedAt: iso(-minutes(5)), resetsAt: iso(-minutes(6)) }), NOW))
      .toMatchObject({ status: 'invalid', issues: ['reset_before_observed'] })
  })
})

describe('evaluateManualQuotas', () => {
  it('returns nothing for disabled providers', () => {
    const q = createDefaultManualQuotas()
    q.antigravity.groups[0].windows[0].observation = obs({})
    expect(evaluateManualQuotas(q, NOW)).toEqual({ antigravity: null, grok: null, hudWindows: [] })
  })

  it('lists every Antigravity model group and keeps hidden windows out of the HUD only', () => {
    const r = evaluateManualQuotas(enabledSample(), NOW)
    expect(r.antigravity!.groups.map(g => [g.id, g.short, g.windows.map(w => `${w.kind}:${w.status}`)])).toEqual([
      ['gemini', 'G', ['5h:ok', 'weekly:ok']],
      ['claude-gpt', 'C', ['5h:missing', 'weekly:unknown']],
    ])
    expect(r.hudWindows.map(w => w.key)).toEqual([
      'antigravity:gemini:5h',
      'antigravity:gemini:weekly',
      'antigravity:claude-gpt:weekly',
      'grok:weekly-pool:weekly',
    ])
    expect(countHudWindows(enabledSample())).toBe(r.hudWindows.length)
  })

  it('shows a Grok pool shared with Cursor once, and only when the plan is confirmed', () => {
    const shared = evaluateManualQuotas(enabledSample(), NOW)
    const grokWindows = shared.hudWindows.filter(w => w.provider === 'grok')
    expect(grokWindows).toHaveLength(1)
    expect(shared.grok).toMatchObject({ contract: 'x-subscription', sharedWith: ['cursor'] })
    expect(grokWindows[0]).toMatchObject({ usedPercent: 42, remainingPercent: 58, basis: 'used' })
    expect(compactLabel(grokWindows[0])).toBe('Gk+Cu 7d')
    expect(ultraLabel(grokWindows[0])).toBe('G+C7d')
    // HUD に Cursor 用の枠は無い（同じ週次枠を2本にしない）
    expect(shared.hudWindows.some(w => w.key.includes('cursor'))).toBe(false)

    const q = enabledSample()
    q.grok.contract = 'unconfirmed'
    const unconfirmed = evaluateManualQuotas(q, NOW)
    expect(unconfirmed.grok!.sharedWith).toBeNull()
    expect(compactLabel(unconfirmed.grok!.window)).toBe('Grok 7d')
    expect(grokSharedWith('standalone')).toEqual([])
  })

  it('counts HUD windows independently of time (window height stays stable when values expire)', () => {
    const q = enabledSample()
    const later = evaluateManualQuotas(q, NOW + minutes(10 * 1440))
    expect(later.hudWindows.map(w => w.status)).toEqual(['expired', 'expired', 'unknown', 'expired'])
    expect(countHudWindows(q)).toBe(later.hudWindows.length)
  })
})

describe('labels and number formatting', () => {
  it('derives unique short names from group names unless one is set', () => {
    const groups = [
      { id: 'a', name: 'Gemini models', windows: [] },
      { id: 'b', name: 'Claude and GPT models', windows: [] },
      { id: 'c', name: 'Gemini 4 Argon', windows: [] },
      { id: 'd', name: 'ジェミニ', windows: [] },
      { id: 'e', name: 'whatever', shortName: 'Neo', windows: [] },
    ]
    expect(groupShortNames(groups)).toEqual(['G', 'C', 'G2', 'ジ', 'Neo'])
  })

  it('builds compact and ultra labels', () => {
    const q = enabledSample()
    q.antigravity.groups.push({ id: 'argon', name: 'Gemini 4 Argon', windows: [{ kind: 'weekly', showInHud: true, observation: null }] })
    const labels = evaluateManualQuotas(q, NOW).hudWindows.map(w => [compactLabel(w), ultraLabel(w)])
    expect(labels).toEqual([
      ['AgG 5h', 'AG5h'],
      ['AgG 7d', 'AG7d'],
      ['AgC 7d', 'AC7d'],
      ['AgG2 7d', 'AG2·7d'],
      ['Gk+Cu 7d', 'G+C7d'],
    ])
  })

  it('formats percentages without hiding entered precision', () => {
    expect(formatPercentShort(31.3)).toBe('31.3')
    expect(formatPercentShort(31.25)).toBe('31.3')
    expect(formatPercentShort(31.04)).toBe('31')
    expect(formatPercentExact(68.7)).toBe('68.7')
    expect(formatPercentExact(100)).toBe('100')
    expect(formatPercentExact(33.333)).toBe('33.33')
  })
})
