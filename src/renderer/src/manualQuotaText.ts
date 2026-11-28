import { useEffect, useState } from 'react'
import type { EvaluatedManualWindow, ManualIssue, ManualStatus } from '../../shared/manualQuotas'
import type { TranslationKey } from './i18n'

type T = (key: TranslationKey, ...args: (string | number)[]) => string

/**
 * 手入力枠の表示は時間で変わる（「2時間前に確認」、確認が古い、リセット済み）。
 * 有効なときだけ一定間隔で再描画し、無効なら既存の表示の描画回数を変えない。
 */
export function useNowTick(enabled: boolean, intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [enabled, intervalMs])
  return now
}

/** 経過時間の短い表記（既存の「〜分前」などの文言を使う） */
export function ageText(t: T, ageMs: number): string {
  const mins = Math.floor(ageMs / 60_000)
  if (mins < 1) return t('justNow')
  if (mins < 60) return t('minutesAgo', mins)
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('hoursAgo', hours)
  return t('daysAgo', Math.floor(hours / 24))
}

/** 「2時間前に確認」 */
export function checkedText(t: T, ageMs: number | null): string | null {
  if (ageMs === null) return null
  if (ageMs < 60_000) return t('manualCheckedJustNow')
  return t('manualChecked', ageText(t, ageMs))
}

const STATUS_KEYS: Record<Exclude<ManualStatus, 'ok'>, TranslationKey> = {
  stale: 'manualStatusStale',
  expired: 'manualStatusExpired',
  missing: 'manualStatusMissing',
  unknown: 'manualStatusUnknown',
  invalid: 'manualStatusInvalid',
}

export function statusText(t: T, status: ManualStatus): string {
  return status === 'ok' ? '' : t(STATUS_KEYS[status])
}

const ISSUE_KEYS: Record<ManualIssue, TranslationKey> = {
  percent_missing: 'manualIssuePercentMissing',
  percent_out_of_range: 'manualIssuePercentRange',
  reset_invalid: 'manualIssueResetInvalid',
  observed_invalid: 'manualIssueObservedInvalid',
  observed_missing: 'manualIssueObservedMissing',
  observed_in_future: 'manualIssueObservedFuture',
  reset_before_observed: 'manualIssueResetBefore',
}

export function issueText(t: T, issue: ManualIssue): string {
  return t(ISSUE_KEYS[issue])
}

/** 現在の値として表示してよい状態か（期限切れ・未入力・不明・異常は数値を出さない） */
export function hasCurrentValue(w: EvaluatedManualWindow): boolean {
  return (w.status === 'ok' || w.status === 'stale') && w.usedPercent !== null
}

/** 注意を促す状態（橙色で示す） */
export function needsAttention(w: EvaluatedManualWindow): boolean {
  return w.status === 'stale' || w.status === 'expired' || w.status === 'invalid'
}

const ANTIGRAVITY_COLORS = ['#8b9cf7', '#22b8cf', '#a3e635', '#f783ac'] as const
const GROK_COLOR = '#9aa5b1'
export const ATTENTION_COLOR = '#e0a12b'

/** 枠ごとのバーの色。Antigravity はグループの並び順で色を変える */
export function manualBaseColor(w: EvaluatedManualWindow, groupIds: string[]): string {
  if (w.provider === 'grok') return GROK_COLOR
  const index = Math.max(0, groupIds.indexOf(w.groupId))
  return ANTIGRAVITY_COLORS[index % ANTIGRAVITY_COLORS.length]
}

/** 使用率による警告色（既存のバーと同じく 70% で黄、90% で橙） */
export function usageColor(usedPercent: number, base: string): string {
  return usedPercent >= 90 ? '#e05a2b' : usedPercent >= 70 ? '#e0a12b' : base
}

/** Detail のカードで使う短い日時（曜日を省き、使用率と同じ行に収める） */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** datetime-local 入力欄の値（ローカル時刻）へ変換する */
export function toDatetimeLocal(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** datetime-local 入力欄の値を ISO 8601 にする。空なら null */
export function fromDatetimeLocal(value: string): string | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toISOString()
}

/** 分単位に丸めた現在時刻（確認日時の既定値） */
export function nowIsoMinute(): string {
  const d = new Date()
  d.setSeconds(0, 0)
  return d.toISOString()
}
