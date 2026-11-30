import { useEffect, useState } from 'react'
import type { ExtraQuotas as ExtraQuotasData, QuotaBar, QuotaState } from '../../../shared/extraQuotas'
import type { Settings } from '../types'
import { useLang, useT } from '../LangContext'
import { useTheme } from '../ThemeContext'
import { calcPacePct } from '../paceUtil'

// Gemini（Antigravity CLI の通知）と Grok（公式の使用量表示の取り込み）を、
// 他のプロバイダーと同じバー／カードで出す。有効にした行は値が無くても常に出し、
// 未取得・期限切れをその行に書く（main.ts の高さ計算もこの前提）。

const HOUR = 60 * 60 * 1000
const GEMINI_COLOR = '#7b8cff'
const GROK_COLOR = '#e879a6'

interface Row {
  key: 'gemini-5h' | 'gemini-weekly' | 'grok-weekly'
  compactLabel: string
  ultraLabel: string
  label: string
  color: string
  periodMs: number
  state: QuotaState
  bar: QuotaBar | null
  /** 状態の基準時刻（Gemini は CLI の通知時刻、Grok は取り込み時刻） */
  at: number | null
  sourceText: string
}

export function useExtraQuotas(settings: Settings): ExtraQuotasData | null {
  const enabled = settings.betaProviders?.antigravity?.enabled === true || settings.betaProviders?.grok?.enabled === true
  const [data, setData] = useState<ExtraQuotasData | null>(null)
  useEffect(() => {
    if (!enabled) { setData(null); return }
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const next = await window.api.getExtraQuotas().catch(() => null)
      if (!active) return
      setData(next)
      timer = setTimeout(refresh, 3000)
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [enabled])
  return data
}

function useRows(settings: Settings, mode: 'detail' | 'compact' | 'ultra'): Row[] {
  const data = useExtraQuotas(settings)
  const t = useT()
  const rows: Row[] = []
  const bp = settings.betaProviders
  const all = mode === 'detail'
  if (bp?.antigravity?.enabled) {
    const g = data?.gemini
    const state: QuotaState = g?.state ?? 'missing'
    const common = { color: GEMINI_COLOR, state, at: g?.receivedAt ?? null, sourceText: t('geminiSourceShort') }
    if (all || (settings.tray.showGemini5h ?? true)) {
      rows.push({ ...common, key: 'gemini-5h', compactLabel: 'Gem 5h', ultraLabel: 'Gm5', label: t('geminiLabel5h'), periodMs: 5 * HOUR, bar: g?.fiveHour ?? null })
    }
    if (all || (settings.tray.showGeminiWeekly ?? true)) {
      rows.push({ ...common, key: 'gemini-weekly', compactLabel: 'Gem 7d', ultraLabel: 'Gm7', label: t('geminiLabelWeekly'), periodMs: 7 * 24 * HOUR, bar: g?.weekly ?? null })
    }
  }
  if (bp?.grok?.enabled) {
    const g = data?.grok
    rows.push({
      key: 'grok-weekly', compactLabel: 'Grok 7d', ultraLabel: 'Grk', label: t('grokLabelWeekly'),
      color: GROK_COLOR, periodMs: 7 * 24 * HOUR, state: g?.state ?? 'missing', bar: g?.weekly ?? null,
      at: g?.observedAt ?? null,
      sourceText: g?.source === 'image' ? t('grokSourceImage') : g?.source === 'text' ? t('grokSourceText') : '',
    })
  }
  return rows
}

function clock(ms: number, lang: string): string {
  return new Date(ms).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', hour12: false })
}

function stamp(ms: number, lang: string): string {
  const d = new Date(ms)
  const sameDay = d.toDateString() === new Date().toDateString()
  return sameDay ? clock(ms, lang) : d.toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}

function relative(iso: string | null): { major: string; minor: string } {
  if (!iso) return { major: '', minor: '' }
  const totalMin = Math.max(0, Math.floor((Date.parse(iso) - Date.now()) / 60000))
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  if (days > 0) return { major: `${days}d`, minor: `${hours}h` }
  if (hours > 0) return { major: `${hours}h`, minor: `${mins}m` }
  return { major: `${mins}m`, minor: '' }
}

function barColor(pct: number, color: string): string {
  return pct >= 90 ? '#e05a2b' : pct >= 70 ? '#e0a12b' : color
}

function stateText(row: Row, t: ReturnType<typeof useT>, lang: string, short: boolean): string {
  if (row.state === 'expired') return short || row.at == null ? t('quotaStateExpiredShort') : t('quotaStateExpired', stamp(row.at, lang))
  return short ? t('quotaStateMissingShort') : t('quotaStateMissing')
}

/** Compact 表示：他のβバーと同じ 28px のバー */
export function ExtraQuotaBars({ settings, barRegion, barTextStyle }: {
  settings: Settings; barRegion: string; barTextStyle: React.CSSProperties
}) {
  const rows = useRows(settings, 'compact')
  const t = useT()
  const th = useTheme()
  const lang = useLang()
  return <>
    {rows.map(row => {
      const has = row.state === 'ok' && row.bar != null
      const pct = has ? Math.min(Math.round(row.bar!.used), 100) : 0
      const reset = has && row.bar!.reset ? new Date(row.bar!.reset) : null
      const rel = relative(reset ? row.bar!.reset : null)
      const pacePct = has && row.bar!.reset ? calcPacePct(row.bar!.reset, row.periodMs, settings.pace) : null
      return (
        <div key={row.key} data-extra-quota={row.key} data-state={row.state} style={{ marginBottom: 4, WebkitAppRegion: barRegion as any }}>
          <div style={{ position: 'relative', height: 28, borderRadius: 4, overflow: 'hidden', background: th.bgBar }}>
            <div style={{ position: 'absolute', inset: 0, width: `${pct}%`, background: barColor(pct, row.color), borderRadius: 4, transition: 'width 0.4s ease' }} />
            <div style={barTextStyle}>
              <span style={{ width: 56, flexShrink: 0, fontSize: 9, overflow: 'hidden', whiteSpace: 'nowrap' }}>{row.compactLabel}</span>
              {has ? <>
                {reset ? <>
                  <span style={{ width: 78, flexShrink: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                    {reset.toLocaleDateString([], { month: 'numeric', day: 'numeric', weekday: 'short' })}
                  </span>
                  <span style={{ width: 58, flexShrink: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                    {reset.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </> : (
                  // 満タンの枠はリセット日時が無いので、日付と時刻の欄をまとめて「未使用」を書く
                  <span style={{ width: 136, flexShrink: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontSize: 10, opacity: 0.85 }}>
                    {t('quotaUnused')}
                  </span>
                )}
                <span style={{ width: 30, flexShrink: 0, textAlign: 'right' }}>{rel.major}</span>
                <span style={{ width: 24, flexShrink: 0, textAlign: 'right' }}>{rel.minor}</span>
                <span style={{ flex: 1, textAlign: 'right' }}>{pct}%</span>
              </> : <>
                <span style={{ flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', opacity: 0.85 }}>{stateText(row, t, lang, false)}</span>
                <span style={{ textAlign: 'right' }}>—</span>
              </>}
            </div>
          </div>
          {pacePct != null && (
            <div style={{ height: 3, borderRadius: 1, background: th.bgBar, marginTop: 1, overflow: 'hidden' }}>
              <div style={{ width: `${pacePct}%`, height: '100%', background: th.textMuted, borderRadius: 1, opacity: 0.5, transition: 'width 0.4s ease' }} />
            </div>
          )}
        </div>
      )
    })}
  </>
}

/** Ultra 表示：16px の細いバー */
export function ExtraQuotaUltraBars({ settings, isStale, textStyle }: {
  settings: Settings; isStale: boolean; textStyle: React.CSSProperties
}) {
  const rows = useRows(settings, 'ultra')
  const t = useT()
  const th = useTheme()
  const lang = useLang()
  return <>
    {rows.map(row => {
      const has = row.state === 'ok' && row.bar != null
      const pct = has ? Math.min(Math.round(row.bar!.used), 100) : 0
      const rel = relative(has ? row.bar!.reset : null)
      return (
        <div key={row.key} data-extra-quota={row.key} data-state={row.state} style={{
          position: 'relative', height: 16, borderRadius: 3, overflow: 'hidden',
          background: isStale ? 'rgba(224,161,43,0.12)' : th.bgBar, marginTop: 2,
        }}>
          <div style={{ position: 'absolute', inset: 0, width: `${pct}%`, background: barColor(pct, row.color), borderRadius: 3, transition: 'width 0.4s ease' }} />
          <div style={textStyle}>
            <span style={{ width: 24, flexShrink: 0 }}>{row.ultraLabel}</span>
            <span style={{ flex: 1 }} />
            {has
              ? <><span style={{ marginRight: 4 }}>{rel.major}{rel.minor}</span><span style={{ minWidth: 26, textAlign: 'right' }}>{pct}%</span></>
              : <span style={{ fontWeight: 600 }}>{stateText(row, t, lang, true)}</span>}
          </div>
        </div>
      )
    })}
  </>
}

/** 詳細表示：他のβカードと同じカード */
export function ExtraQuotaCards({ settings }: { settings: Settings }) {
  const rows = useRows(settings, 'detail')
  const t = useT()
  const th = useTheme()
  const lang = useLang()
  if (!rows.length) return null
  return (
    <div style={{ padding: '0 10px 4px' }}>
      <div style={{ fontSize: 10, color: th.textMuted, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 4, paddingLeft: 2 }}>{t('extraQuotaSection')}</div>
      {rows.map(row => {
        const has = row.state === 'ok' && row.bar != null
        const pct = has ? Math.min(Math.round(row.bar!.used), 100) : 0
        const color = barColor(pct, row.color)
        const reset = has && row.bar!.reset
          ? new Date(row.bar!.reset).toLocaleString(lang, { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
          : null
        const status = has && row.at != null
          ? `${t('quotaStateOk', stamp(row.at, lang))} · ${row.sourceText}`
          : stateText(row, t, lang, false)
        return (
          <div key={row.key} data-extra-quota={row.key} data-state={row.state} style={{ background: th.bgCardExtra, border: `1px solid ${th.borderCardExtra}`, borderRadius: 8, padding: '7px 10px', marginBottom: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: th.textSub }}>{row.label}</span>
                <span style={{ fontSize: 10, color: '#e0a12b', background: '#e0a12b18', border: '1px solid #e0a12b33', borderRadius: 4, padding: '1px 5px' }}>β</span>
              </div>
              <span style={{ fontSize: 16, fontWeight: 700, color: has ? color : th.textFaint }}>{has ? `${pct}%` : '—'}</span>
            </div>
            <div style={{ background: th.bgBar, borderRadius: 3, height: 5, marginBottom: 5, overflow: 'hidden' }}>
              <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 3, transition: 'width 0.4s ease' }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: th.textMuted }}>
              <span>{has ? t('quotaLeft', Math.max(0, Math.round((100 - row.bar!.used) * 100) / 100)) : ''}</span>
              <span>{has ? (reset ? `${t('betaResetLabel')} ${reset}` : t('quotaUnused')) : ''}</span>
            </div>
            <div style={{ fontSize: 10, color: row.state === 'ok' ? th.textDesc : '#e0a12b', marginTop: 3 }}>{status}</div>
          </div>
        )
      })}
    </div>
  )
}
