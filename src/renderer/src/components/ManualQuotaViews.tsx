import type { CSSProperties } from 'react'
import type { Settings } from '../types'
import {
  compactLabel,
  evaluateManualQuotas,
  formatPercentExact,
  formatPercentShort,
  ultraLabel,
  type EvaluatedManualQuotas,
  type EvaluatedManualWindow,
} from '../../../shared/manualQuotas'
import { useT } from '../LangContext'
import { useTheme } from '../ThemeContext'
import { calcPacePct } from '../paceUtil'
import {
  ATTENTION_COLOR,
  checkedText,
  formatDateTime,
  hasCurrentValue,
  issueText,
  manualBaseColor,
  needsAttention,
  statusText,
  usageColor,
} from '../manualQuotaText'

// Antigravity・Grok の手入力枠を HUD の3つの表示に並べる。
// 塗りと右端の%は既存の Claude/Codex と同じ「使用率」。残りの割合・入力した値・確認日時は補足の行に出す。
// 期限切れ・未入力・不明・異常の枠は数値を出さず、状態の文言を出す（推定値で埋めない）。
// 高さは main.ts の COMPACT_MANUAL_BAR_H / DETAIL_MANUAL_CARD_H と合わせる。

type T = ReturnType<typeof useT>

function groupIdsOf(evaluated: EvaluatedManualQuotas): string[] {
  return evaluated.antigravity?.groups.map(g => g.id) ?? []
}

function windowName(t: T, w: EvaluatedManualWindow): string {
  return t(w.kind === '5h' ? 'manualWindow5h' : 'manualWindowWeekly')
}

/** Detail のカード見出し（例: Gemini models · 5時間枠 / Grok + Cursor · 週次枠） */
function cardTitle(t: T, w: EvaluatedManualWindow): string {
  if (w.provider === 'grok') return `${w.sharedWith?.includes('cursor') ? 'Grok + Cursor' : 'Grok'} · ${windowName(t, w)}`
  return `${w.groupName} · ${windowName(t, w)}`
}

function enteredText(t: T, w: EvaluatedManualWindow): string | null {
  if (w.enteredPercent === null || w.basis === null) return null
  const value = formatPercentExact(w.enteredPercent)
  return w.basis === 'remaining' ? t('manualEnteredRemaining', value) : t('manualEnteredUsed', value)
}

function pacePctOf(w: EvaluatedManualWindow, settings: Settings): number | null {
  if (!hasCurrentValue(w) || !w.resetsAt) return null
  return calcPacePct(w.resetsAt, w.windowMinutes * 60_000, settings.pace)
}

interface ResetParts { date: string; time: string; major: string; minor: string }

/** Compact の列（日付・時刻・残り時間）。CompactView の formatReset と同じ書式 */
function resetParts(iso: string, nowMs: number): ResetParts {
  const d = new Date(iso)
  const date = d.toLocaleDateString([], { month: 'numeric', day: 'numeric', weekday: 'short' })
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const totalMin = Math.max(0, Math.floor((d.getTime() - nowMs) / 60000))
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  if (days > 0) return { date, time, major: `${days}d`, minor: `${hours}h` }
  if (hours > 0) return { date, time, major: `${hours}h`, minor: `${mins}m` }
  return { date, time, major: `${mins}m`, minor: '' }
}

/** 数値を出せない状態の短い表示（Ultra の残り時間の欄・Detail の見出しの右側） */
function shortStatus(t: T, w: EvaluatedManualWindow): string {
  const key = w.status === 'expired' ? 'manualUltraExpired'
    : w.status === 'unknown' ? 'manualUltraUnknown'
      : w.status === 'invalid' ? 'manualUltraInvalid'
        : 'manualUltraMissing'
  return t(key)
}

function compactValueText(w: EvaluatedManualWindow): string {
  if (hasCurrentValue(w)) return `${formatPercentShort(w.usedPercent!)}%`
  if (w.status === 'unknown') return '?'
  if (w.status === 'invalid') return '!'
  return '—'
}

/** Compact の補足行（出所・確認からの時間・残り、または状態） */
function compactMeta(t: T, w: EvaluatedManualWindow): string {
  const parts: string[] = [t('manualBadge')]
  const checked = checkedText(t, w.observedAgeMs)
  if (hasCurrentValue(w)) {
    if (checked) parts.push(checked)
    parts.push(t('manualLeft', formatPercentShort(w.remainingPercent!)))
  } else {
    parts.push(statusText(t, w.status))
    if (w.status === 'unknown' && checked) parts.push(checked)
  }
  return `${needsAttention(w) ? '⚠ ' : ''}${parts.join(' · ')}`
}

export function ManualCompactBars({ settings, nowMs, barRegion, barTextStyle }: {
  settings: Settings
  nowMs: number
  barRegion: string
  barTextStyle: CSSProperties
}) {
  const t = useT()
  const th = useTheme()
  const evaluated = evaluateManualQuotas(settings.manualQuotas, nowMs)
  if (evaluated.hudWindows.length === 0) return null
  const groupIds = groupIdsOf(evaluated)

  return (
    <>
      {evaluated.hudWindows.map(w => {
        const current = hasCurrentValue(w)
        const fill = current ? Math.min(100, Math.max(0, w.usedPercent!)) : 0
        const color = current ? usageColor(w.usedPercent!, manualBaseColor(w, groupIds)) : 'transparent'
        const reset = current && w.resetsAt ? resetParts(w.resetsAt, nowMs) : null
        const pacePct = pacePctOf(w, settings)
        const attention = needsAttention(w)
        return (
          <div key={w.key} data-manual-key={w.key} style={{ marginBottom: 4, WebkitAppRegion: barRegion as any }}>
            <div style={{
              position: 'relative',
              height: 28,
              borderRadius: 4,
              overflow: 'hidden',
              background: th.bgBar,
              outline: `1px dashed ${attention ? ATTENTION_COLOR : th.border}`,
              outlineOffset: -1,
            }}>
              <div style={{
                position: 'absolute',
                inset: 0,
                width: `${fill}%`,
                background: color,
                opacity: w.status === 'stale' ? 0.55 : 1,
                borderRadius: 4,
                transition: 'width 0.4s ease',
              }} />
              <div style={barTextStyle}>
                <span style={{ width: 56, flexShrink: 0, fontSize: 9, overflow: 'hidden', whiteSpace: 'nowrap' }}>{compactLabel(w)}</span>
                <span style={{ width: 78, flexShrink: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>{reset ? reset.date : current ? '—' : ''}</span>
                <span style={{ width: 58, flexShrink: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>{reset?.time ?? ''}</span>
                <span style={{ width: 30, flexShrink: 0, textAlign: 'right' }}>{reset?.major ?? ''}</span>
                <span style={{ width: 24, flexShrink: 0, textAlign: 'right' }}>{reset?.minor ?? ''}</span>
                <span style={{ flex: 1, textAlign: 'right', whiteSpace: 'nowrap' }}>{compactValueText(w)}</span>
              </div>
            </div>
            <div style={{ height: 3, marginTop: 1, borderRadius: 1, background: pacePct != null ? th.bgBar : 'transparent', overflow: 'hidden' }}>
              {pacePct != null && (
                <div style={{ width: `${pacePct}%`, height: '100%', background: th.textMuted, borderRadius: 1, opacity: 0.5 }} />
              )}
            </div>
            <div style={{
              height: 14,
              lineHeight: '14px',
              fontSize: 10,
              padding: '0 1px',
              color: attention ? ATTENTION_COLOR : th.textMuted,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}>
              {compactMeta(t, w)}
            </div>
          </div>
        )
      })}
    </>
  )
}

/** UltraCompactView のバー定義と同じ形（手入力枠用の項目を足したもの） */
export interface ManualUltraBar {
  key: string
  label: string
  color: string
  pct: number
  resetAt: string | null
  periodMs: number | null
  valueText: string
  /** 指定時は残り時間の代わりにこの文言を出す（状態の表示） */
  relText?: string
  manual: true
  attention: boolean
}

export function manualUltraBars(settings: Settings, nowMs: number, t: T): ManualUltraBar[] {
  const evaluated = evaluateManualQuotas(settings.manualQuotas, nowMs)
  const groupIds = groupIdsOf(evaluated)
  return evaluated.hudWindows.map(w => {
    const current = hasCurrentValue(w)
    const base = {
      key: `manual:${w.key}`,
      label: ultraLabel(w),
      color: manualBaseColor(w, groupIds),
      manual: true as const,
      attention: needsAttention(w),
    }
    if (current) {
      return {
        ...base,
        pct: Math.min(100, Math.max(0, Math.round(w.usedPercent!))),
        resetAt: w.resetsAt,
        periodMs: w.windowMinutes * 60_000,
        valueText: `${formatPercentShort(w.usedPercent!)}%`,
      }
    }
    return { ...base, pct: 0, resetAt: null, periodMs: null, valueText: w.status === 'invalid' ? '!' : '—', relText: shortStatus(t, w) }
  })
}

const sectionHeader = (color: string): CSSProperties => ({
  fontSize: 10, color, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 4, paddingLeft: 2,
})

export function ManualDetailSections({ settings, nowMs }: { settings: Settings; nowMs: number }) {
  const th = useTheme()
  const evaluated = evaluateManualQuotas(settings.manualQuotas, nowMs)
  if (evaluated.hudWindows.length === 0) return null
  const groupIds = groupIdsOf(evaluated)
  const sections: { title: string; windows: EvaluatedManualWindow[] }[] = []
  const ag = evaluated.hudWindows.filter(w => w.provider === 'antigravity')
  const grok = evaluated.hudWindows.filter(w => w.provider === 'grok')
  if (ag.length > 0) sections.push({ title: 'Antigravity', windows: ag })
  if (grok.length > 0) sections.push({ title: 'Grok', windows: grok })

  return (
    <>
      {sections.map(section => (
        <div key={section.title} style={{ padding: '0 10px 4px' }}>
          <div style={sectionHeader(th.textMuted)}>{section.title}</div>
          {section.windows.map(w => (
            <ManualDetailCard key={w.key} w={w} settings={settings} color={manualBaseColor(w, groupIds)} contract={evaluated.grok?.contract ?? null} />
          ))}
        </div>
      ))}
    </>
  )
}

function ManualDetailCard({ w, settings, color, contract }: {
  w: EvaluatedManualWindow
  settings: Settings
  color: string
  contract: 'unconfirmed' | 'standalone' | 'x-subscription' | null
}) {
  const t = useT()
  const th = useTheme()
  const current = hasCurrentValue(w)
  const attention = needsAttention(w)
  const valueColor = current ? usageColor(w.usedPercent!, color) : attention ? ATTENTION_COLOR : th.textMuted
  const pacePct = pacePctOf(w, settings)
  const checked = checkedText(t, w.observedAgeMs)
  const entered = enteredText(t, w)

  // 2行目: 使用率と残り（または状態の説明）／リセット日時
  let line2Left: string
  if (current) line2Left = t('manualUsedRemaining', formatPercentExact(w.usedPercent!), formatPercentExact(w.remainingPercent!))
  else if (w.status === 'invalid') line2Left = w.issues.map(issue => issueText(t, issue)).join(' ')
  else if (w.status === 'missing') line2Left = t('manualMissingHint')
  else if (w.status === 'unknown') line2Left = t('manualUnknownHint')
  else line2Left = statusText(t, w.status)
  const line2Right = w.resetsAt ? t('manualResetAt', formatDateTime(w.resetsAt)) : current ? t('manualResetUnknown') : ''
  // 3行目: 入力した値と確認日時（いつの値か）。確認が古いときは ⚠ と橙色で示す（文言は見出しの枠色と Compact の表示に合わせて短くする）
  const line3Left = [entered, checked].filter(Boolean).join(' · ')
  const planLine = w.provider === 'grok' && contract
    ? (contract === 'x-subscription' ? t('manualSharedCursor')
      : t('manualPlanLine', t(contract === 'standalone' ? 'manualContractStandalone' : 'manualContractUnconfirmed')))
    : null

  return (
    <div data-manual-key={w.key} style={{
      background: th.bgCardExtra,
      border: `1px dashed ${attention ? ATTENTION_COLOR : th.borderCardExtra}`,
      borderRadius: 8,
      padding: '7px 10px',
      marginBottom: 6,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4, gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: th.textSub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cardTitle(t, w)}</span>
          <span style={{ fontSize: 10, color: th.textMuted, border: `1px solid ${th.borderInput}`, borderRadius: 4, padding: '0 5px', flexShrink: 0 }}>{t('manualBadge')}</span>
        </div>
        <span style={{ fontSize: current ? 16 : 12, fontWeight: 700, color: valueColor, whiteSpace: 'nowrap' }} title={current ? undefined : statusText(t, w.status)}>
          {current ? `${formatPercentShort(w.usedPercent!)}%` : shortStatus(t, w)}
        </span>
      </div>
      <div style={{ background: th.bgBar, borderRadius: 3, height: 5, overflow: 'hidden' }}>
        <div style={{ width: `${current ? Math.min(100, w.usedPercent!) : 0}%`, height: '100%', background: valueColor, opacity: w.status === 'stale' ? 0.55 : 1, borderRadius: 3, transition: 'width 0.4s ease' }} />
      </div>
      <div style={{ height: 3, borderRadius: 1, background: pacePct != null ? th.bgBar : 'transparent', marginTop: 1, marginBottom: 4, overflow: 'hidden' }}>
        {pacePct != null && <div style={{ width: `${pacePct}%`, height: '100%', background: th.textMuted, borderRadius: 1, opacity: 0.5 }} />}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, gap: 8 }}>
        <span style={{ color: w.status === 'invalid' ? ATTENTION_COLOR : th.textMuted }}>{line2Left}</span>
        <span style={{ color: th.textMuted, whiteSpace: 'nowrap' }}>{line2Right}</span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10, marginTop: 3, gap: 8 }}>
        <span style={{ color: w.status === 'stale' ? ATTENTION_COLOR : th.textDesc }} title={w.status === 'stale' ? t('manualStatusStale') : undefined}>
          {w.status === 'stale' ? '⚠ ' : ''}{line3Left}
        </span>
        <button
          onClick={() => window.api.openSettings('manual-quotas')}
          style={{ background: 'none', border: 'none', color: th.textMuted, cursor: 'pointer', fontSize: 10, padding: 0, textDecoration: 'underline', flexShrink: 0 }}
        >
          {t('manualUpdate')}
        </button>
      </div>
      {planLine && <div style={{ fontSize: 10, color: th.textDesc, marginTop: 3 }}>{planLine}</div>}
    </div>
  )
}
