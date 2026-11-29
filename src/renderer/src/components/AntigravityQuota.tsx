import { useEffect, useState } from 'react'
import type { AntigravitySnapshot } from '../../../shared/antigravity'
import { useLang, useT } from '../LangContext'
import { useTheme } from '../ThemeContext'

export function AntigravityQuota({ mode }: { mode: 'detail' | 'compact' | 'ultra' }) {
  const [snapshot, setSnapshot] = useState<AntigravitySnapshot | null>(null)
  const t = useT()
  const th = useTheme()
  const lang = useLang()
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const next = await window.api.getAntigravityQuota().catch(() => null)
      if (!active) return
      setSnapshot(next)
      timer = setTimeout(refresh, 3000)
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [])

  const detail = mode === 'detail'
  const ultra = mode === 'ultra'
  const time = snapshot && Object.keys(snapshot.buckets).length
    ? new Date(snapshot.receivedAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', hour12: false })
    : '—'
  return (
    <section aria-label="Antigravity" style={{ padding: detail ? '2px 12px 6px' : '2px 3px', color: th.textSub, fontSize: ultra ? 9 : 11, lineHeight: ultra ? '14px' : '17px' }}>
      <div style={{ color: th.textLabel, whiteSpace: 'nowrap' }}>
        Antigravity β · {t('quotaRemaining')} · {time}
      </div>
      {(['gemini', '3p'] as const).map(group => (
        <div key={group} style={{ display: 'grid', gridTemplateColumns: ultra ? '48px 1fr 1fr' : '86px 1fr 1fr', gap: 2 }}>
          <span>{group === 'gemini' ? 'Gemini' : ultra ? 'Claude/GPT' : 'Claude / GPT'}</span>
          {(['5h', 'weekly'] as const).map(period => {
            const bucket = snapshot?.buckets[`${group}-${period}`]
            const remaining = bucket ? `${Number((bucket.fraction * 100).toFixed(ultra ? 0 : 2))}%` : '—'
            const reset = bucket?.reset && new Date(bucket.reset).toLocaleString(lang, {
              month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
            })
            return <div key={period} title={reset ? `${t('betaResetLabel')} ${reset}` : undefined}>
              <div style={{ whiteSpace: 'nowrap' }}>{period === '5h' ? '5h' : '7d'} {remaining}</div>
              {detail && <div style={{ fontSize: 10, color: th.textMuted }}>↻ {reset ?? '—'}</div>}
            </div>
          })}
        </div>
      ))}
    </section>
  )
}
