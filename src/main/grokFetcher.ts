import { readFile } from 'fs/promises'
import type { GrokUsageData } from '../shared/usageProviders'
import { cliLaunch, CliNotFoundError, runCli } from './cliCommand'
import { grokAuthPath, isGrokAccessTokenFresh, parseGrokAuth, type GrokSession } from './grokAuth'
import { grokProxyBase, mapGrokBillingWindows, parseGrokCliUsage, resolveGrokBillingConfig } from './grokUsage'

// Request shape adapted from stablyai/orca (MIT). See NOTICE.

const API_TIMEOUT_MS = 10_000
const CLI_TIMEOUT_MS = 8_000

export type ProviderLoginStatus = 'logged-in' | 'logged-out' | 'unknown'

type CliRun = { code: number; stdout: string; stderr: string } | 'missing'

export interface GrokFetcherDeps {
  env?: NodeJS.ProcessEnv
  homeDir?: string
  now?: () => number
  readAuthFile?: (path: string) => Promise<string>
  fetchImpl?: typeof fetch
  runUsageCli?: () => Promise<CliRun>
}

let cliUsageUnsupported = false

export function resetGrokCliSupportForTests(): void {
  cliUsageUnsupported = false
}

export class GrokFetcher {
  private loginStatus: ProviderLoginStatus = 'unknown'
  private logCallback: ((...args: unknown[]) => void) | null = null

  constructor(private readonly deps: GrokFetcherDeps = {}) {}

  setLogCallback(cb: (...args: unknown[]) => void): void { this.logCallback = cb }
  getLoginStatus(): ProviderLoginStatus { return this.loginStatus }
  private log(...args: unknown[]): void { this.logCallback?.(...args) }

  async fetchData(): Promise<GrokUsageData | null> {
    const env = this.deps.env ?? process.env
    const now = this.deps.now?.() ?? Date.now()
    let raw: string
    try {
      raw = this.deps.readAuthFile
        ? await this.deps.readAuthFile(grokAuthPath(env, this.deps.homeDir))
        : await readFile(grokAuthPath(env, this.deps.homeDir), 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return this.finish({ weekly: null, monthly: null, planType: null, status: 'signed-out' })
      this.log('grok: auth read failed')
      return this.finish({ weekly: null, monthly: null, planType: null, status: 'error' })
    }

    const auth = parseGrokAuth(raw, now)
    if (auth.status === 'missing') return this.finish({ weekly: null, monthly: null, planType: null, status: 'signed-out' })
    if (auth.status === 'invalid') return this.finish({ weekly: null, monthly: null, planType: null, status: 'error' })

    const needsCli = auth.cursorIssued || (auth.freshCursor != null && !isGrokAccessTokenFresh(auth.session, now))
    if (needsCli) {
      const cli = await this.readCliUsage()
      if (cli) return this.finish(cli)
      if (auth.cursorIssued) return this.finish({ weekly: null, monthly: null, planType: null, status: 'unsupported' })
      return this.finish({ weekly: null, monthly: null, planType: null, status: 'expired' })
    }
    if (!isGrokAccessTokenFresh(auth.session, now)) {
      return this.finish({ weekly: null, monthly: null, planType: null, status: 'expired' })
    }
    return this.finish(await this.fetchBilling(auth.session, env))
  }

  private finish(data: GrokUsageData): GrokUsageData {
    this.loginStatus = data.status === 'signed-out' || data.status === 'expired'
      ? 'logged-out'
      : data.status === 'error'
        ? 'unknown'
        : 'logged-in'
    return data
  }

  private async readCliUsage(): Promise<GrokUsageData | null> {
    if (cliUsageUnsupported) return null
    let run: CliRun
    try {
      run = await (this.deps.runUsageCli ?? defaultGrokUsageCli)()
    } catch {
      // Do not log the Error message: Node includes CLI stderr, which must not reach the log file.
      this.log('grok: usage cli failed')
      return null
    }
    if (run === 'missing') return null
    if (run.code !== 0) {
      if (/unknown (?:command|subcommand)|unrecognized (?:command|subcommand|option|argument)/i.test(`${run.stderr}\n${run.stdout}`)) {
        cliUsageUnsupported = true
      }
      return null
    }
    const parsed = parseGrokCliUsage(run.stdout)
    if (!parsed) return null
    return { ...parsed, status: 'ok' }
  }

  private async fetchBilling(session: GrokSession, env: NodeJS.ProcessEnv): Promise<GrokUsageData> {
    const base = grokProxyBase(env)
    const credits = await this.getBilling(`${base}/billing?format=credits`, session)
    if (credits.kind === 'auth') return empty('expired')
    if (credits.kind === 'error') return empty('error')
    if (credits.weekly || credits.monthly) {
      return { weekly: credits.weekly, monthly: credits.monthly, planType: credits.planType, status: 'ok' }
    }
    const fallback = await this.getBilling(`${base}/billing`, session)
    if (fallback.kind === 'auth') return empty('expired')
    if (fallback.kind === 'error') return empty('error')
    if (fallback.weekly || fallback.monthly) {
      return { weekly: fallback.weekly, monthly: fallback.monthly, planType: fallback.planType ?? credits.planType, status: 'ok' }
    }
    return { weekly: null, monthly: null, planType: credits.planType ?? fallback.planType, status: 'unavailable' }
  }

  private async getBilling(url: string, session: GrokSession): Promise<
    | { kind: 'ok'; weekly: GrokUsageData['weekly']; monthly: GrokUsageData['monthly']; planType: string | null }
    | { kind: 'auth' }
    | { kind: 'error' }
  > {
    const fetchImpl = this.deps.fetchImpl ?? fetch
    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.accessToken}`,
      'X-XAI-Token-Auth': 'xai-grok-cli',
      Accept: 'application/json',
    }
    if (session.userId) headers['x-userid'] = session.userId
    try {
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) })
      this.log('grok: billing', res.status, url.includes('format=credits') ? 'credits' : 'default')
      if (res.status === 401 || res.status === 403) return { kind: 'auth' }
      if (!res.ok) return { kind: 'error' }
      const body: unknown = await res.json()
      const config = resolveGrokBillingConfig(body)
      if (!config) return { kind: 'ok', weekly: null, monthly: null, planType: null }
      const mapped = mapGrokBillingWindows(config)
      return { kind: 'ok', ...mapped }
    } catch {
      this.log('grok: billing request failed')
      return { kind: 'error' }
    }
  }
}

function empty(status: GrokUsageData['status']): GrokUsageData {
  return { weekly: null, monthly: null, planType: null, status }
}

async function defaultGrokUsageCli(): Promise<CliRun> {
  let launch: ReturnType<typeof cliLaunch>
  try {
    launch = cliLaunch({ name: 'grok', args: ['usage', '--json'], overrideEnv: 'GROK_BIN', shimEnvKey: 'CLAUDE_USAGE_HUD_GROK_CMD' })
  } catch (err) {
    if (err instanceof CliNotFoundError) return 'missing'
    throw err
  }
  try {
    return await runCli(launch, CLI_TIMEOUT_MS)
  } catch (err) {
    if (err instanceof CliNotFoundError) return 'missing'
    throw err
  }
}
