import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  DEFAULT_BASIS,
  GROK_CONTRACTS,
  MAX_GROUPS,
  createDefaultManualQuotas,
  evaluateObservation,
  formatPercentExact,
  type GrokContract,
  type ManualBasis,
  type ManualGroupConfig,
  type ManualObservation,
  type ManualQuotaProvider,
  type ManualQuotasSettings,
  type ManualWindowConfig,
  type ManualWindowKind,
} from '../../../shared/manualQuotas'
import { useT } from '../LangContext'
import { useTheme } from '../ThemeContext'
import type { TranslationKey } from '../i18n'
import { ATTENTION_COLOR, fromDatetimeLocal, issueText, nowIsoMinute, statusText, toDatetimeLocal } from '../manualQuotaText'

// 設定画面の「Antigravity・Grok の利用枠」。公式画面の数値を写す欄で、保存は既存の「設定を保存」で行う。
// 入力中もプレビューで、HUD とローカル API が同じ値をどう扱うか（使用率・残り・状態）を示す。

type Th = ReturnType<typeof useTheme>
type T = ReturnType<typeof useT>

interface Props {
  value: ManualQuotasSettings | undefined
  onChange: (next: ManualQuotasSettings) => void
  inputStyle: CSSProperties
  secondaryBtn: CSSProperties
}

/** 公式画面の並び（Antigravity CLI の /usage は週次枠が先）に合わせて入力欄を並べる */
const FORM_ORDER: ManualWindowKind[] = ['weekly', '5h']

const CONTRACT_KEYS: Record<GrokContract, TranslationKey> = {
  unconfirmed: 'manualContractUnconfirmed',
  standalone: 'manualContractStandalone',
  'x-subscription': 'manualContractX',
}

function newGroupId(groups: ManualGroupConfig[]): string {
  let n = groups.length + 1
  while (groups.some(g => g.id === `group-${n}`)) n++
  return `group-${n}`
}

export function ManualQuotasSettings({ value, onChange, inputStyle, secondaryBtn }: Props) {
  const t = useT()
  const th = useTheme()
  // main が読み込み時に正規化した値をそのまま編集する（入力途中の空欄などを描画のたびに直さない）。
  // 保存時に main がもう一度正規化する
  const q = value ?? createDefaultManualQuotas()

  const setAg = (ag: ManualQuotasSettings['antigravity']) => onChange({ ...q, antigravity: ag })
  const setGrok = (grok: ManualQuotasSettings['grok']) => onChange({ ...q, grok })
  const setGroup = (index: number, group: ManualGroupConfig) =>
    setAg({ ...q.antigravity, groups: q.antigravity.groups.map((g, i) => (i === index ? group : g)) })

  return (
    <div>
      <p style={{ fontSize: 12, color: th.textSub, marginBottom: 6, lineHeight: 1.5 }}>{t('manualSectionIntro')}</p>
      <p style={{ fontSize: 11, color: th.textFaint2, marginBottom: 12, lineHeight: 1.5 }}>{t('manualWhy')}</p>

      {/* Antigravity */}
      <ProviderBlock th={th} title="Google Antigravity (Gemini)">
        <Check label={t('manualAgEnable')} checked={q.antigravity.enabled} onChange={v => setAg({ ...q.antigravity, enabled: v })} th={th} />
        <Hint th={th}>{t('manualAgWhere')}</Hint>
        {q.antigravity.enabled && (
          <>
            {q.antigravity.groups.map((group, index) => (
              <GroupEditor
                key={group.id}
                group={group}
                onChange={g => setGroup(index, g)}
                onRemove={() => setAg({ ...q.antigravity, groups: q.antigravity.groups.filter((_, i) => i !== index) })}
                inputStyle={inputStyle}
                secondaryBtn={secondaryBtn}
                t={t}
                th={th}
              />
            ))}
            {q.antigravity.groups.length < MAX_GROUPS && (
              <button
                style={{ ...secondaryBtn, marginTop: 4 }}
                onClick={() => setAg({
                  ...q.antigravity,
                  groups: [...q.antigravity.groups, {
                    id: newGroupId(q.antigravity.groups),
                    name: '',
                    windows: [{ kind: '5h', showInHud: true, observation: null }, { kind: 'weekly', showInHud: true, observation: null }],
                  }],
                })}
              >
                {t('manualAddGroup')}
              </button>
            )}
          </>
        )}
      </ProviderBlock>

      {/* Grok */}
      <ProviderBlock th={th} title="Grok">
        <Check label={t('manualGrokEnable')} checked={q.grok.enabled} onChange={v => setGrok({ ...q.grok, enabled: v })} th={th} />
        <Hint th={th}>{t('manualGrokWhere')}</Hint>
        {q.grok.enabled && (
          <>
            <div style={{ fontSize: 12, color: th.textLabel, margin: '8px 0 4px' }}>{t('manualContractLabel')}</div>
            <div role="radiogroup" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {GROK_CONTRACTS.map(contract => (
                <label key={contract} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: th.textSub, cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="grok-contract"
                    value={contract}
                    checked={q.grok.contract === contract}
                    onChange={() => setGrok({ ...q.grok, contract })}
                  />
                  {t(CONTRACT_KEYS[contract])}
                </label>
              ))}
            </div>
            <Hint th={th}>{t(q.grok.contract === 'x-subscription' ? 'manualContractXNote' : 'manualContractUnconfirmedNote')}</Hint>
            <WindowEditor
              provider="grok"
              window={q.grok.window}
              onChange={w => setGrok({ ...q.grok, window: w })}
              inputStyle={inputStyle}
              secondaryBtn={secondaryBtn}
              t={t}
              th={th}
            />
          </>
        )}
      </ProviderBlock>

      <div style={{ fontSize: 11, color: th.textFaint2, marginTop: 4 }}>{t('manualSaveHint')}</div>
    </div>
  )
}

function ProviderBlock({ title, children, th }: { title: string; children: ReactNode; th: Th }) {
  return (
    <div style={{ borderTop: `1px solid ${th.borderSection}`, paddingTop: 10, marginBottom: 12 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: th.textMuted, marginBottom: 6 }}>{title}</div>
      {children}
    </div>
  )
}

function Hint({ children, th }: { children: ReactNode; th: Th }) {
  return <div style={{ fontSize: 11, color: th.textFaint2, margin: '4px 0 6px', lineHeight: 1.5 }}>{children}</div>
}

function Check({ label, checked, onChange, th }: { label: string; checked: boolean; onChange: (v: boolean) => void; th: Th }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: th.textSub }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

function GroupEditor({ group, onChange, onRemove, inputStyle, secondaryBtn, t, th }: {
  group: ManualGroupConfig
  onChange: (g: ManualGroupConfig) => void
  onRemove: () => void
  inputStyle: CSSProperties
  secondaryBtn: CSSProperties
  t: T
  th: Th
}) {
  const hasKind = (kind: ManualWindowKind) => group.windows.some(w => w.kind === kind)
  const toggleKind = (kind: ManualWindowKind, on: boolean) => {
    const windows = on
      ? [...group.windows.filter(w => w.kind !== kind), { kind, showInHud: true, observation: null }]
      : group.windows.filter(w => w.kind !== kind)
    onChange({ ...group, windows })
  }
  const setWindow = (w: ManualWindowConfig) => onChange({ ...group, windows: group.windows.map(x => (x.kind === w.kind ? w : x)) })

  return (
    <div data-group-id={group.id} style={{ border: `1px solid ${th.borderSection}`, borderRadius: 8, padding: 10, margin: '8px 0' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <label style={{ flex: 1, fontSize: 11, color: th.textLabel }}>
          {t('manualGroupName')}
          <input
            type="text"
            value={group.name}
            maxLength={60}
            onChange={e => onChange({ ...group, name: e.target.value })}
            style={{ ...inputStyle, marginTop: 2 }}
          />
        </label>
        <label style={{ width: 64, fontSize: 11, color: th.textLabel }} title={t('manualGroupShortHint')}>
          {t('manualGroupShort')}
          <input
            type="text"
            value={group.shortName ?? ''}
            maxLength={3}
            onChange={e => onChange({ ...group, shortName: e.target.value || undefined })}
            style={{ ...inputStyle, marginTop: 2 }}
          />
        </label>
        <button style={{ ...secondaryBtn, fontSize: 11 }} onClick={onRemove}>{t('manualRemoveGroup')}</button>
      </div>
      <div style={{ display: 'flex', gap: 14, margin: '8px 0 2px' }}>
        {FORM_ORDER.map(kind => (
          <Check
            key={kind}
            label={t(kind === '5h' ? 'manualWindow5h' : 'manualWindowWeekly')}
            checked={hasKind(kind)}
            onChange={on => toggleKind(kind, on)}
            th={th}
          />
        ))}
      </div>
      {FORM_ORDER.map(kind => {
        const w = group.windows.find(x => x.kind === kind)
        return w ? (
          <WindowEditor key={kind} provider="antigravity" window={w} onChange={setWindow} inputStyle={inputStyle} secondaryBtn={secondaryBtn} t={t} th={th} />
        ) : null
      })}
    </div>
  )
}

function WindowEditor({ provider, window: w, onChange, inputStyle, secondaryBtn, t, th }: {
  provider: ManualQuotaProvider
  window: ManualWindowConfig
  onChange: (w: ManualWindowConfig) => void
  inputStyle: CSSProperties
  secondaryBtn: CSSProperties
  t: T
  th: Th
}) {
  // 確認日時を利用者が直接入力した後は、値を変えても自動では書き換えない
  const [observedTouched, setObservedTouched] = useState(false)
  const obs = w.observation

  const update = (patch: Partial<ManualObservation>, auto: boolean) => {
    const base: ManualObservation = obs ?? { state: 'value', basis: DEFAULT_BASIS[provider], percent: null, resetsAt: null, observedAt: null }
    const next: ManualObservation = { ...base, ...patch }
    // 値・基準・不明の切り替えは「今、公式画面を見て入力した」とみなし、確認日時を今にする
    if (auto && (!observedTouched || !next.observedAt)) next.observedAt = nowIsoMinute()
    onChange({ ...w, observation: next })
  }

  const evaluated = evaluateObservation(w.kind, obs, Date.now())
  const basis: ManualBasis = obs?.basis ?? DEFAULT_BASIS[provider]
  const unknown = obs?.state === 'unknown'
  const smallInput: CSSProperties = { ...inputStyle, padding: '4px 8px', fontSize: 12 }
  const toggleBtn = (active: boolean): CSSProperties => ({
    ...secondaryBtn,
    padding: '4px 10px',
    fontSize: 12,
    background: active ? th.bgSelected : th.bgInput,
    color: active ? th.text : th.textMuted,
    fontWeight: active ? 600 : 400,
  })

  let preview: { text: string; color: string }
  if (evaluated.status === 'ok' || evaluated.status === 'stale') {
    const text = t('manualPreview', formatPercentExact(evaluated.usedPercent!), formatPercentExact(evaluated.remainingPercent!))
    preview = evaluated.status === 'stale'
      ? { text: `${text} · ${statusText(t, 'stale')}`, color: ATTENTION_COLOR }
      : { text, color: th.textSub }
  } else if (evaluated.status === 'invalid') {
    preview = { text: evaluated.issues.map(issue => issueText(t, issue)).join(' '), color: '#e57373' }
  } else {
    preview = { text: statusText(t, evaluated.status), color: evaluated.status === 'expired' ? ATTENTION_COLOR : th.textMuted }
  }

  return (
    <div data-provider={provider} data-window-kind={w.kind} style={{ background: th.bgInput, borderRadius: 6, padding: 8, marginTop: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: th.textSub }}>{t(w.kind === '5h' ? 'manualWindow5h' : 'manualWindowWeekly')}</span>
        <span style={{ marginLeft: 'auto' }} />
        <Check label={t('manualShowInHud')} checked={w.showInHud} onChange={v => onChange({ ...w, showInHud: v })} th={th} />
        <button style={{ ...secondaryBtn, padding: '3px 8px', fontSize: 11 }} disabled={!obs} onClick={() => { setObservedTouched(false); onChange({ ...w, observation: null }) }}>
          {t('manualClear')}
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11, color: th.textLabel }}>{t('manualValueLabel')}</span>
        <input
          type="number"
          min={0}
          max={100}
          step="any"
          inputMode="decimal"
          aria-label={t('manualValueLabel')}
          value={obs?.percent ?? ''}
          disabled={unknown}
          onChange={e => update({ state: 'value', percent: e.target.value === '' ? null : Number(e.target.value) }, true)}
          style={{ ...smallInput, width: 80, opacity: unknown ? 0.5 : 1 }}
        />
        <span style={{ fontSize: 12, color: th.textSub }}>%</span>
        <button type="button" data-basis="remaining" style={toggleBtn(basis === 'remaining')} onClick={() => update({ basis: 'remaining' }, true)}>{t('manualBasisRemaining')}</button>
        <button type="button" data-basis="used" style={toggleBtn(basis === 'used')} onClick={() => update({ basis: 'used' }, true)}>{t('manualBasisUsed')}</button>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: th.textMuted, cursor: 'pointer' }}>
          <input type="checkbox" checked={unknown} onChange={e => update({ state: e.target.checked ? 'unknown' : 'value' }, true)} />
          {t('manualUnknownToggle')}
        </label>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: '6px 8px', alignItems: 'center', marginTop: 8 }}>
        <span style={{ fontSize: 11, color: th.textLabel }}>{t('manualResetLabel')}</span>
        <input
          type="datetime-local"
          aria-label={t('manualResetLabel')}
          value={toDatetimeLocal(obs?.resetsAt ?? null)}
          onChange={e => update({ resetsAt: fromDatetimeLocal(e.target.value) }, false)}
          style={smallInput}
        />
        <span style={{ fontSize: 10, color: th.textFaint2, maxWidth: 120 }}>{t('manualResetHint')}</span>
        <span style={{ fontSize: 11, color: th.textLabel }}>{t('manualObservedLabel')}</span>
        <input
          type="datetime-local"
          aria-label={t('manualObservedLabel')}
          value={toDatetimeLocal(obs?.observedAt ?? null)}
          onChange={e => { setObservedTouched(true); update({ observedAt: fromDatetimeLocal(e.target.value) }, false) }}
          style={smallInput}
        />
        <button type="button" style={{ ...secondaryBtn, padding: '3px 8px', fontSize: 11 }} onClick={() => { setObservedTouched(true); update({ observedAt: nowIsoMinute() }, false) }}>
          {t('manualNow')}
        </button>
      </div>

      <div role="status" data-preview-status={evaluated.status} style={{ fontSize: 11, color: preview.color, marginTop: 8, minHeight: 14 }}>
        {preview.text}
      </div>
    </div>
  )
}
