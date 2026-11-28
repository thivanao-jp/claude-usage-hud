/**
 * Google Antigravity（Gemini）と Grok の利用枠を、各サービスの公式画面から手入力した観測値として扱う。
 *
 * どちらも HUD からは自動取得しない（2026-11 時点の一次資料で確認）:
 * - Antigravity: 利用規約が第三者のソフトウェアからサービスへアクセスすることを禁じている。残量は
 *   IDE の Settings → Models と CLI の /usage（対話画面）にだけ表示され、取得用の公開 API はない。
 * - Grok: 契約の週次枠を返す公開 API も、文書化された CLI の出力形式もない。使用率は grok.com の
 *   Settings → Usage（The X Subscription では Dashboard → Usage）に表示される。
 *
 * そのため値はすべて source: 'manual'。観測していない数値、リセット後の値、追加クレジットは推定しない。
 * Electron に依存しない純粋ロジックで、main / renderer / テストから共通に使う。
 */

export type ManualQuotaProvider = 'antigravity' | 'grok'

/** 枠の種類。Antigravity はモデルグループごとに5時間枠と週次枠、Grok は週次枠1つ */
export type ManualWindowKind = '5h' | 'weekly'

/** 公式画面の数値が「使用済み」の割合か「残り」の割合か */
export type ManualBasis = 'used' | 'remaining'

/**
 * Grok の契約形態。The X Subscription では Grok と Cursor（Grok モデル）が1つの週次枠を共有する。
 * - unconfirmed: 未確認（共有するかどうかを決めつけない）
 * - standalone: SuperGrok / X Premium など、Grok だけの週次枠
 * - x-subscription: The X Subscription（Cursor と共有）
 */
export type GrokContract = 'unconfirmed' | 'standalone' | 'x-subscription'

export interface ManualObservation {
  /** 'value' = 数値を読み取った / 'unknown' = 公式画面で値を確認できなかった */
  state: 'value' | 'unknown'
  basis: ManualBasis
  /** 公式画面の数値（basis の意味のまま保存）。0〜100 が正常範囲。範囲外もそのまま残し、異常として扱う */
  percent: number | null
  /** リセット日時（ISO 8601）。公式画面に表示がなければ null */
  resetsAt: string | null
  /** 公式画面を見た日時（ISO 8601） */
  observedAt: string | null
}

export interface ManualWindowConfig {
  kind: ManualWindowKind
  showInHud: boolean
  /** null = まだ入力していない（欠測） */
  observation: ManualObservation | null
}

export interface ManualGroupConfig {
  id: string
  name: string
  /** HUD で使う短い名前（任意・最大3文字）。空なら name から作る */
  shortName?: string
  windows: ManualWindowConfig[]
}

export interface ManualQuotasSettings {
  version: 1
  antigravity: {
    enabled: boolean
    groups: ManualGroupConfig[]
  }
  grok: {
    enabled: boolean
    contract: GrokContract
    /** 週次枠（kind は常に 'weekly'） */
    window: ManualWindowConfig
  }
}

/**
 * 評価後の状態。
 * - ok: 値があり、リセット前で、観測が新しい
 * - stale: 値はリセット前のものだが、観測から時間がたっている
 * - expired: 観測した値のリセット日時を過ぎた（今の値は分からない）
 * - missing: 未入力
 * - unknown: 公式画面で値を確認できなかったと記録した
 * - invalid: 入力値が範囲外・日時が不正など
 */
export type ManualStatus = 'ok' | 'stale' | 'expired' | 'missing' | 'unknown' | 'invalid'

export type ManualIssue =
  | 'percent_missing'
  | 'percent_out_of_range'
  | 'reset_invalid'
  | 'observed_invalid'
  | 'observed_missing'
  | 'observed_in_future'
  | 'reset_before_observed'

export interface EvaluatedManualWindow {
  /** `${provider}:${groupId}:${kind}` */
  key: string
  provider: ManualQuotaProvider
  groupId: string
  groupName: string
  /** HUD 用の短い名前（Antigravity のグループ名から作る。Grok は空） */
  groupShort: string
  kind: ManualWindowKind
  windowMinutes: number
  showInHud: boolean
  source: 'manual'
  status: ManualStatus
  issues: ManualIssue[]
  basis: ManualBasis | null
  /** 入力された数値（有限の数のときだけ） */
  enteredPercent: number | null
  /** 現在の値として扱える（ok / stale）ときだけ入る */
  usedPercent: number | null
  remainingPercent: number | null
  resetsAt: string | null
  observedAt: string | null
  observedAgeMs: number | null
  staleAfterMs: number
  /** この枠を共有する別製品。null = 未確認、[] = 共有なし */
  sharedWith: string[] | null
}

export interface EvaluatedManualGroup {
  id: string
  name: string
  short: string
  windows: EvaluatedManualWindow[]
}

export interface EvaluatedManualQuotas {
  antigravity: { groups: EvaluatedManualGroup[] } | null
  grok: { contract: GrokContract; sharedWith: string[] | null; window: EvaluatedManualWindow } | null
  /** HUD（Compact / Ultra / Detail）に並べる順の枠（showInHud のものだけ） */
  hudWindows: EvaluatedManualWindow[]
}

export const MANUAL_QUOTAS_VERSION = 1 as const
export const WINDOW_KINDS: readonly ManualWindowKind[] = ['5h', 'weekly']
export const WINDOW_MINUTES: Record<ManualWindowKind, number> = { '5h': 300, weekly: 7 * 24 * 60 }
/** 観測が古いとみなすまでの時間。5時間枠は1時間、週次枠は24時間 */
export const STALE_AFTER_MS: Record<ManualWindowKind, number> = { '5h': 60 * 60 * 1000, weekly: 24 * 60 * 60 * 1000 }
/** 観測日時が未来でも、端末の時計のずれとして許す幅 */
export const FUTURE_TOLERANCE_MS = 5 * 60 * 1000
/** 公式画面の表示に合わせた既定の基準。Antigravity は残り、Grok は使用率を表示する */
export const DEFAULT_BASIS: Record<ManualQuotaProvider, ManualBasis> = { antigravity: 'remaining', grok: 'used' }
export const GROK_CONTRACTS: readonly GrokContract[] = ['unconfirmed', 'standalone', 'x-subscription']
export const GROK_GROUP_ID = 'weekly-pool'
export const MAX_GROUPS = 12

const MAX_ID_LENGTH = 64
const MAX_NAME_LENGTH = 60
const MAX_SHORT_LENGTH = 3
const MAX_TIME_LENGTH = 64

/** Grok の契約形態から、週次枠を共有する別製品を返す */
export function grokSharedWith(contract: GrokContract): string[] | null {
  if (contract === 'x-subscription') return ['cursor']
  if (contract === 'standalone') return []
  return null
}

function defaultWindow(kind: ManualWindowKind): ManualWindowConfig {
  return { kind, showInHud: true, observation: null }
}

/**
 * Antigravity CLI の /usage（Models & Quota）に並ぶモデルグループ。
 * どちらのグループも週次枠と5時間枠を持つ（無料・Google AI Plus は週次枠のみなので設定で外せる）。
 */
export function createDefaultAntigravityGroups(): ManualGroupConfig[] {
  return [
    { id: 'gemini', name: 'Gemini models', windows: [defaultWindow('5h'), defaultWindow('weekly')] },
    { id: 'claude-gpt', name: 'Claude and GPT models', windows: [defaultWindow('5h'), defaultWindow('weekly')] },
  ]
}

export function createDefaultManualQuotas(): ManualQuotasSettings {
  return {
    version: MANUAL_QUOTAS_VERSION,
    antigravity: { enabled: false, groups: createDefaultAntigravityGroups() },
    grok: { enabled: false, contract: 'unconfirmed', window: defaultWindow('weekly') },
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function cleanString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLength) : null
}

/** 文字数（サロゲートペアを分割しない）で切り詰める */
function truncateChars(value: string | null, maxChars: number): string | null {
  if (value === null) return null
  return Array.from(value).slice(0, maxChars).join('')
}

function normalizePercent(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

function normalizeObservation(raw: unknown, defaultBasis: ManualBasis): ManualObservation | null {
  const rec = asRecord(raw)
  if (!rec) return null
  return {
    state: rec.state === 'unknown' ? 'unknown' : 'value',
    basis: rec.basis === 'used' || rec.basis === 'remaining' ? rec.basis : defaultBasis,
    percent: normalizePercent(rec.percent),
    resetsAt: cleanString(rec.resetsAt, MAX_TIME_LENGTH),
    observedAt: cleanString(rec.observedAt, MAX_TIME_LENGTH),
  }
}

function normalizeWindow(raw: unknown, kind: ManualWindowKind, defaultBasis: ManualBasis): ManualWindowConfig {
  const rec = asRecord(raw)
  if (!rec) return defaultWindow(kind)
  return {
    kind,
    showInHud: typeof rec.showInHud === 'boolean' ? rec.showInHud : true,
    observation: normalizeObservation(rec.observation, defaultBasis),
  }
}

function normalizeGroups(raw: unknown[]): ManualGroupConfig[] {
  const groups: ManualGroupConfig[] = []
  const usedIds = new Set<string>()
  for (const item of raw.slice(0, MAX_GROUPS)) {
    const rec = asRecord(item)
    if (!rec) continue
    const index = groups.length + 1
    let id = cleanString(rec.id, MAX_ID_LENGTH) ?? `group-${index}`
    if (usedIds.has(id)) {
      let n = 2
      while (usedIds.has(`${id}-${n}`)) n++
      id = `${id}-${n}`
    }
    usedIds.add(id)
    // windows が配列なら、そこにある種類だけを残す（空配列 = 利用者が両方の枠を外した）。キー自体が無ければ両方の枠を置く
    const windows: ManualWindowConfig[] = []
    if (Array.isArray(rec.windows)) {
      for (const kind of WINDOW_KINDS) {
        const found = rec.windows.find(w => asRecord(w)?.kind === kind)
        if (found !== undefined) windows.push(normalizeWindow(found, kind, DEFAULT_BASIS.antigravity))
      }
    } else {
      windows.push(defaultWindow('5h'), defaultWindow('weekly'))
    }
    const shortName = truncateChars(cleanString(rec.shortName, MAX_NAME_LENGTH), MAX_SHORT_LENGTH)
    groups.push({
      id,
      name: cleanString(rec.name, MAX_NAME_LENGTH) ?? `Group ${index}`,
      ...(shortName ? { shortName } : {}),
      windows,
    })
  }
  return groups
}

/**
 * 保存済みの値（旧版の設定に無い場合や、壊れた値を含む）を現在の形にそろえる。
 * 不明なキーは捨て、型が合わない値は既定値に戻す。入力値そのもの（範囲外の%や不正な日時）は残し、評価で異常として示す。
 */
export function normalizeManualQuotas(raw: unknown): ManualQuotasSettings {
  const defaults = createDefaultManualQuotas()
  const rec = asRecord(raw)
  if (!rec) return defaults
  const ag = asRecord(rec.antigravity)
  const grok = asRecord(rec.grok)
  const contract = GROK_CONTRACTS.includes(grok?.contract as GrokContract) ? grok!.contract as GrokContract : 'unconfirmed'
  return {
    version: MANUAL_QUOTAS_VERSION,
    antigravity: {
      enabled: ag?.enabled === true,
      groups: Array.isArray(ag?.groups) ? normalizeGroups(ag!.groups as unknown[]) : defaults.antigravity.groups,
    },
    grok: {
      enabled: grok?.enabled === true,
      contract,
      window: normalizeWindow(grok?.window, 'weekly', DEFAULT_BASIS.grok),
    },
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** 公式画面の数値を、使用率と残りの割合の組にする（0〜100 の範囲内の値だけを渡す） */
export function convertPercent(percent: number, basis: ManualBasis): { usedPercent: number; remainingPercent: number } {
  if (basis === 'used') return { usedPercent: round2(percent), remainingPercent: round2(100 - percent) }
  return { usedPercent: round2(100 - percent), remainingPercent: round2(percent) }
}

function parseTime(value: string | null): { ok: boolean; ms: number | null; iso: string | null } {
  if (value === null) return { ok: true, ms: null, iso: null }
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return { ok: false, ms: null, iso: null }
  return { ok: true, ms, iso: new Date(ms).toISOString() }
}

/** 1つの枠の観測値を評価する。nowMs は呼び出し側でそろえる（API とHUDで同じ時刻を使うため） */
export function evaluateObservation(
  kind: ManualWindowKind,
  observation: ManualObservation | null,
  nowMs: number,
): Pick<EvaluatedManualWindow, 'status' | 'issues' | 'basis' | 'enteredPercent' | 'usedPercent' | 'remainingPercent' | 'resetsAt' | 'observedAt' | 'observedAgeMs' | 'staleAfterMs'> {
  const staleAfterMs = STALE_AFTER_MS[kind]
  if (!observation) {
    return {
      status: 'missing', issues: [], basis: null, enteredPercent: null, usedPercent: null, remainingPercent: null,
      resetsAt: null, observedAt: null, observedAgeMs: null, staleAfterMs,
    }
  }

  const issues: ManualIssue[] = []
  const reset = parseTime(observation.resetsAt)
  const observed = parseTime(observation.observedAt)
  if (!reset.ok) issues.push('reset_invalid')
  if (!observed.ok) issues.push('observed_invalid')
  else if (observed.ms === null) issues.push('observed_missing')
  else if (observed.ms > nowMs + FUTURE_TOLERANCE_MS) issues.push('observed_in_future')
  if (reset.ms !== null && observed.ms !== null && reset.ms <= observed.ms) issues.push('reset_before_observed')

  const percent = observation.percent
  const entered = typeof percent === 'number' && Number.isFinite(percent) ? percent : null
  const base = {
    issues,
    basis: observation.basis,
    enteredPercent: observation.state === 'value' ? entered : null,
    usedPercent: null as number | null,
    remainingPercent: null as number | null,
    resetsAt: reset.iso,
    observedAt: observed.iso,
    observedAgeMs: observed.ms !== null ? Math.max(0, nowMs - observed.ms) : null,
    staleAfterMs,
  }

  if (observation.state === 'unknown') return { ...base, status: 'unknown' }
  if (entered === null) return { ...base, status: 'missing', issues: [...issues, 'percent_missing'] }
  if (entered < 0 || entered > 100) return { ...base, status: 'invalid', issues: [...issues, 'percent_out_of_range'] }
  if (issues.length > 0) return { ...base, status: 'invalid' }
  // リセット日時を過ぎた値は、もう今の値ではない。リセット後の値は推定しない
  if (reset.ms !== null && reset.ms <= nowMs) return { ...base, status: 'expired' }
  const converted = convertPercent(entered, observation.basis)
  const stale = base.observedAgeMs !== null && base.observedAgeMs > staleAfterMs
  return { ...base, ...converted, status: stale ? 'stale' : 'ok' }
}

/** HUD 用の短いグループ名。指定がなければ名前の最初の文字を使い、重複したら番号を付ける */
export function groupShortNames(groups: ManualGroupConfig[]): string[] {
  const seen = new Map<string, number>()
  return groups.map(group => {
    const custom = truncateChars(group.shortName?.trim() || null, MAX_SHORT_LENGTH)
    if (custom) return custom
    const initial = (group.name.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase()
    const count = (seen.get(initial) ?? 0) + 1
    seen.set(initial, count)
    return count === 1 ? initial : `${initial}${count}`
  })
}

function sortedWindows(windows: ManualWindowConfig[]): ManualWindowConfig[] {
  return WINDOW_KINDS.map(kind => windows.find(w => w.kind === kind)).filter((w): w is ManualWindowConfig => !!w)
}

export function evaluateManualQuotas(raw: ManualQuotasSettings | undefined | null, nowMs: number = Date.now()): EvaluatedManualQuotas {
  const settings = normalizeManualQuotas(raw)
  const hudWindows: EvaluatedManualWindow[] = []

  let antigravity: EvaluatedManualQuotas['antigravity'] = null
  if (settings.antigravity.enabled) {
    const shorts = groupShortNames(settings.antigravity.groups)
    const groups = settings.antigravity.groups.map((group, i) => {
      const windows = sortedWindows(group.windows).map(w => ({
        key: `antigravity:${group.id}:${w.kind}`,
        provider: 'antigravity' as const,
        groupId: group.id,
        groupName: group.name,
        groupShort: shorts[i],
        kind: w.kind,
        windowMinutes: WINDOW_MINUTES[w.kind],
        showInHud: w.showInHud,
        source: 'manual' as const,
        sharedWith: [] as string[],
        ...evaluateObservation(w.kind, w.observation, nowMs),
      }))
      hudWindows.push(...windows.filter(w => w.showInHud))
      return { id: group.id, name: group.name, short: shorts[i], windows }
    })
    antigravity = { groups }
  }

  let grok: EvaluatedManualQuotas['grok'] = null
  if (settings.grok.enabled) {
    const sharedWith = grokSharedWith(settings.grok.contract)
    const w = settings.grok.window
    const window: EvaluatedManualWindow = {
      key: `grok:${GROK_GROUP_ID}:weekly`,
      provider: 'grok',
      groupId: GROK_GROUP_ID,
      groupName: 'Grok',
      groupShort: '',
      kind: 'weekly',
      windowMinutes: WINDOW_MINUTES.weekly,
      showInHud: w.showInHud,
      source: 'manual',
      sharedWith,
      ...evaluateObservation('weekly', w.observation, nowMs),
    }
    if (window.showInHud) hudWindows.push(window)
    grok = { contract: settings.grok.contract, sharedWith, window }
  }

  return { antigravity, grok, hudWindows }
}

/** HUD に並ぶ枠の数（時刻に依存しない。ウィンドウの高さ計算に使う） */
export function countHudWindows(raw: ManualQuotasSettings | undefined | null): number {
  const settings = normalizeManualQuotas(raw)
  let count = 0
  if (settings.antigravity.enabled) {
    for (const group of settings.antigravity.groups) count += group.windows.filter(w => w.showInHud).length
  }
  if (settings.grok.enabled && settings.grok.window.showInHud) count++
  return count
}

/** Antigravity と Grok のどちらかが有効か */
export function hasEnabledManualQuotas(raw: ManualQuotasSettings | undefined | null): boolean {
  const settings = normalizeManualQuotas(raw)
  return settings.antigravity.enabled || settings.grok.enabled
}

function windowShort(kind: ManualWindowKind): string {
  return kind === '5h' ? '5h' : '7d'
}

function sharesWithCursor(w: EvaluatedManualWindow): boolean {
  return w.sharedWith?.includes('cursor') ?? false
}

/** Compact 表示・トレイのツールチップ用のラベル（例: AgG 5h / Grok 7d / Gk+Cu 7d） */
export function compactLabel(w: EvaluatedManualWindow): string {
  if (w.provider === 'grok') return `${sharesWithCursor(w) ? 'Gk+Cu' : 'Grok'} ${windowShort(w.kind)}`
  return `Ag${w.groupShort} ${windowShort(w.kind)}`
}

/** Ultra 表示用のさらに短いラベル（例: AG5h / Gk7d / G+C7d） */
export function ultraLabel(w: EvaluatedManualWindow): string {
  if (w.provider === 'grok') return `${sharesWithCursor(w) ? 'G+C' : 'Gk'}${windowShort(w.kind)}`
  const sep = w.groupShort.length > 1 ? '·' : ''
  return `A${w.groupShort}${sep}${windowShort(w.kind)}`
}

/** 0〜100 の割合を、整数ならそのまま、そうでなければ小数第1位まで（例: 31 / 31.3） */
export function formatPercentShort(n: number): string {
  const rounded = Math.round(n * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** 入力値の表示用（小数第2位まで。末尾の0は落とす: 68.7 / 100 / 33.33） */
export function formatPercentExact(n: number): string {
  return String(round2(n))
}
