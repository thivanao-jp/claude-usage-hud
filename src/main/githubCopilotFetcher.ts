import { BrowserWindow } from 'electron'
import { homedir } from 'os'
import { join } from 'path'
import { cliLaunch, CliNotFoundError, runCli } from './cliCommand'

export interface CopilotUsageData {
  used: number
  limit: number
  utilization: number  // 0-100
  resetDate: string | null
  planType: string
  /** True when the primary quota (AI credits / premium interactions) is unlimited. */
  unlimited?: boolean
}

export type CopilotLoginStatus = 'logged-in' | 'logged-out' | 'unknown'

const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user'

/**
 * [β] GitHub Copilot の月間リミット使用量を取得する。
 *
 * 優先順位:
 *   1. gh CLI で取得した OAuth token → GitHub REST API (copilot_internal/user)
 *   2. 隠し BrowserWindow の GitHub セッション経由での内部 API 呼び出し（フォールバック）
 *
 * 2026-06 以降の AI Credits は同じ `quota_snapshots.premium_interactions` に入る
 * （entitlement / remaining / quota_remaining / percent_remaining、小数可）。
 * `remaining` が無い応答を 0 として 100% 使用にはしない。unlimited のプライマリ枠は
 * chat/completions へ落とさない。
 *
 * NOTE: copilot_internal/user は非公式エンドポイント。
 */
export class GitHubCopilotFetcher {
  private win: BrowserWindow | null = null
  private loginStatus: CopilotLoginStatus = 'unknown'
  private logCallback: ((...args: unknown[]) => void) | null = null
  private statusChangeCallback: ((status: CopilotLoginStatus) => void) | null = null

  constructor(private readonly io: {
    fetchImpl?: typeof fetch
    readToken?: () => Promise<string | null>
    /** Tests skip the hidden GitHub window. */
    allowBrowser?: boolean
  } = {}) {}

  setLogCallback(cb: (...args: unknown[]) => void): void { this.logCallback = cb }
  setStatusChangeCallback(cb: (status: CopilotLoginStatus) => void): void { this.statusChangeCallback = cb }
  getLoginStatus(): CopilotLoginStatus { return this.loginStatus }

  private log(...args: unknown[]): void { this.logCallback?.(...args) }

  private setStatus(status: CopilotLoginStatus): void {
    if (this.loginStatus !== status) {
      this.loginStatus = status
      this.statusChangeCallback?.(status)
    }
  }

  private async getToken(): Promise<string | null> {
    if (this.io.readToken) return this.io.readToken()
    return readGhAuthToken()
  }

  async fetchData(): Promise<CopilotUsageData | null> {
    const token = await this.getToken()
    let authFailed = false
    if (token) {
      const result = await this.fetchViaToken(token)
      if (result !== 'auth-error') return result
      authFailed = true
    }

    if (this.io.allowBrowser === false) {
      if (!token || authFailed) this.setStatus('logged-out')
      return null
    }
    const browser = await this.fetchViaBrowser()
    if (browser == null && authFailed && this.loginStatus !== 'logged-in') this.setStatus('logged-out')
    return browser
  }

  private async fetchViaToken(token: string): Promise<CopilotUsageData | null | 'auth-error'> {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      // GitHub rejects requests without a User-Agent with 403, which used to look like a logout.
      'User-Agent': 'claude-usage-hud',
    }

    try {
      const res = await (this.io.fetchImpl ?? fetch)(COPILOT_USER_URL, { headers })
      this.log('copilot: copilot_internal/user status:', res.status)
      if (res.status === 401 || res.status === 403) {
        return 'auth-error'
      }
      if (res.ok) {
        const data = await res.json() as Record<string, unknown>
        this.log('copilot: copilot_internal/user raw:', JSON.stringify(data))
        const parsed = parseCopilotUsageResponse(data)
        this.setStatus('logged-in')
        return parsed
      }
      this.log('copilot: copilot_internal/user unexpected status', res.status)
    } catch (e) {
      this.log('copilot: fetch error:', e)
    }

    return null
  }

  private async fetchViaBrowser(): Promise<CopilotUsageData | null> {
    try {
      await this.loadGitHub()
    } catch {
      return null
    }

    const win = this.ensureWindow()

    type RawResult = { error: string } | { data: unknown }
    let raw: RawResult | null = null

    try {
      raw = await win.webContents.executeJavaScript(`
        (async () => {
          try {
            const login = document.querySelector('meta[name="user-login"]')?.getAttribute('content') || ''
            const endpoints = [
              'https://github.com/settings/copilot/usage.json',
              'https://github.com/github-copilot/usage',
              'https://github.com/settings/copilot/features.json',
            ]
            for (const ep of endpoints) {
              const r = await fetch(ep, { credentials: 'include', headers: { 'Accept': 'application/json' } })
              const type = r.headers.get('content-type') || ''
              if (r.ok && type.includes('json')) {
                const d = await r.json()
                return { data: d }
              }
            }
            if (!login) return { error: 'session:logged-out' }
            return { error: 'no-endpoint' }
          } catch (e) {
            return { error: String(e) }
          }
        })()
      `, true) as RawResult
    } catch {
      return null
    }

    this.log('copilot: browser raw:', JSON.stringify(raw))

    if (!raw || 'error' in raw) {
      const err = (raw as { error: string } | null)?.error ?? ''
      if (err.includes('session')) this.setStatus('logged-out')
      return null
    }

    this.setStatus('logged-in')
    return parseCopilotUsageResponse((raw as { data: unknown }).data as Record<string, unknown>)
  }

  async showLoginWindow(): Promise<void> {
    const win = this.ensureWindow()
    const current = win.webContents.getURL()
    if (!current.includes('github.com')) {
      await new Promise<void>((resolve) => {
        win.webContents.once('did-finish-load', resolve)
        win.loadURL('https://github.com/login').catch(resolve)
      })
    }
    win.show()
    win.focus()
  }

  hideLoginWindow(): void { this.win?.hide() }

  private async loadGitHub(): Promise<void> {
    const win = this.ensureWindow()
    const current = win.webContents.getURL()
    if (current.includes('github.com')) return

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Load timeout')), 20000)
      win.webContents.once('did-finish-load', () => { clearTimeout(timer); resolve() })
      win.loadURL('https://github.com').catch(reject)
    })
  }

  private createWindow(): BrowserWindow {
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      title: 'GitHub',
      webPreferences: {
        partition: 'persist:github',
        nodeIntegration: false,
        contextIsolation: true,
      }
    })
    win.webContents.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    )
    win.on('close', (e) => { e.preventDefault(); win.hide() })
    win.on('closed', () => { this.win = null })
    return win
  }

  private ensureWindow(): BrowserWindow {
    if (!this.win || this.win.isDestroyed()) this.win = this.createWindow()
    return this.win
  }

  destroy(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.removeAllListeners('close')
      this.win.destroy()
    }
    this.win = null
  }
}

/** Packaged apps do not inherit a login-shell PATH, so resolve `gh` explicitly. */
export async function readGhAuthToken(): Promise<string | null> {
  try {
    const launch = cliLaunch({
      name: 'gh',
      args: ['auth', 'token'],
      overrideEnv: 'GH_BIN',
      extraPath: ghExtraPath(),
      shimEnvKey: 'CLAUDE_USAGE_HUD_GH_CMD',
    })
    const result = await runCli(launch, 5000)
    if (result.code !== 0) return null
    const token = result.stdout.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0 && !line.includes(' '))
    return token || null
  } catch (err) {
    if (err instanceof CliNotFoundError) return null
    return null
  }
}

function ghExtraPath(): string[] {
  const home = homedir()
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles
    const localAppData = process.env.LOCALAPPDATA
    return [
      programFiles ? join(programFiles, 'GitHub CLI') : '',
      localAppData ? join(localAppData, 'GitHub CLI') : '',
    ].filter(Boolean)
  }
  return [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin')]
}

/**
 * レスポンスから使用量データを解析する。
 * `remaining` が欠けるときに 0 とみなして 100% にはしない。percent_remaining を使う。
 * `has_quota: false` または `entitlement: 0`（unlimited ではない）は枠なしであり、
 * premium_interactions がその形なら chat / completions にフォールバックする。
 */
export function parseCopilotUsageResponse(data: Record<string, unknown>): CopilotUsageData | null {
  const planType = String(data['copilot_plan'] ?? data['plan'] ?? 'unknown')
  const resetDate = String(data['quota_reset_date_utc'] ?? data['quota_reset_date'] ?? '') || null

  const snapshots = data['quota_snapshots']
  if (snapshots && typeof snapshots === 'object') {
    const snaps = snapshots as Record<string, unknown>
    const primaryKeys = ['premium_interactions', 'ai_credits', 'credits']
    let blockChatFallback = false
    for (const key of primaryKeys) {
      if (!(key in snaps)) continue
      const state = quotaState(snaps[key])
      if (state === 'inactive') continue
      const parsed = parseSnapshot(snaps[key], planType, resetDate)
      if (parsed) return parsed
      // A real primary bucket that we could not read must not be replaced by chat.
      // An inactive one (no quota / zero entitlement) is skipped above.
      blockChatFallback = true
    }
    if (!blockChatFallback) {
      for (const key of ['chat', 'completions']) {
        const parsed = parseSnapshot(snaps[key], planType, resetDate)
        if (parsed) return parsed
      }
    }
  }

  return parseFlat(data, planType, resetDate)
}

/** unlimited stays a result. has_quota false or entitlement 0 is not an active meter. */
function quotaState(snap: unknown): 'unlimited' | 'inactive' | 'active' {
  if (!snap || typeof snap !== 'object') return 'inactive'
  const s = snap as Record<string, unknown>
  if (s['unlimited'] === true) return 'unlimited'
  if (s['has_quota'] === false) return 'inactive'
  const entitlement = finiteNumber(s['entitlement'])
  if (entitlement === 0) return 'inactive'
  return 'active'
}

function parseSnapshot(snap: unknown, planType: string, resetDate: string | null): CopilotUsageData | null {
  if (!snap || typeof snap !== 'object') return null
  const s = snap as Record<string, unknown>
  if (s['unlimited'] === true) {
    return { used: 0, limit: 0, utilization: 0, resetDate, planType, unlimited: true }
  }
  // Free plans report premium_interactions as has_quota false, entitlement 0, percent_remaining 0.
  // That is "no premium quota", not 100% used.
  if (s['has_quota'] === false) return null
  const entitlement = finiteNumber(s['entitlement'])
  if (entitlement === 0) return null
  const remaining = firstNumber(s, ['remaining', 'quota_remaining'])
  const percentRemaining = finiteNumber(s['percent_remaining'])
  if (entitlement != null && entitlement > 0 && remaining != null) {
    const used = Math.max(0, entitlement - remaining)
    return quota(used, entitlement, resetDate, planType)
  }
  if (percentRemaining != null) {
    const utilization = clampPercent(100 - percentRemaining)
    if (entitlement != null && entitlement > 0) {
      return quota(entitlement * (utilization / 100), entitlement, resetDate, planType)
    }
    return quota(utilization, 100, resetDate, planType)
  }
  return null
}

function parseFlat(data: Record<string, unknown>, planType: string, resetDate: string | null): CopilotUsageData | null {
  const limit = firstNumber(data, [
    'monthly_included_requests', 'quota_monthly', 'monthly_quota', 'monthly_requests_limit',
    'ai_credits_included', 'ai_credits_entitlement', 'monthly_credits',
  ])
  const used = firstNumber(data, [
    'used_requests', 'quota_used', 'monthly_requests_used', 'premium_requests_used',
    'ai_credits_used', 'credits_used',
  ])
  const remaining = firstNumber(data, [
    'remaining_requests', 'quota_remaining', 'premium_requests_remaining',
    'ai_credits_remaining', 'credits_remaining',
  ])
  if (limit != null && limit > 0) {
    const actualUsed = used != null ? used : (remaining != null ? limit - remaining : null)
    if (actualUsed == null) return null
    return quota(Math.max(0, actualUsed), limit, resetDate, planType)
  }
  if (used != null && remaining != null && used + remaining > 0) {
    return quota(used, used + remaining, resetDate, planType)
  }
  return null
}

function quota(used: number, limit: number, resetDate: string | null, planType: string): CopilotUsageData {
  return {
    used,
    limit,
    utilization: clampPercent(limit > 0 ? (used / limit) * 100 : 0),
    resetDate,
    planType,
  }
}

function firstNumber(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    if (!(key in record)) continue
    const value = finiteNumber(record[key])
    if (value != null) return value
  }
  return null
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}
