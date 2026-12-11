import { homedir } from 'os'
import { join } from 'path'
import type { AntigravityUsageData } from '../shared/usageProviders'
import { detectAgyCredentials, type AgyCredentialPresence } from './agyCredentials'
import {
  AGY_PROBE_ENV,
  AGY_USAGE_ARGS,
  AGY_VERSION_ARGS,
  agyStdoutShowsModelTurn,
  agyVersionSupportsUsage,
  parseAgyUsageStdout,
  parseAgyVersion,
} from './agyUsage'
import { cliLaunch, CliNotFoundError, runCli } from './cliCommand'

// Invocation rules adapted from stablyai/orca (MIT). See NOTICE.

const VERSION_TIMEOUT_MS = 5_000
const USAGE_TIMEOUT_MS = 30_000

type CliRun = { code: number; stdout: string; stderr: string } | 'missing'

export interface AgyFetcherDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  checkCredentials?: () => Promise<AgyCredentialPresence>
  runCommand?: (args: readonly string[]) => Promise<CliRun>
}

let usageLatched = false

export function resetAgySafetyLatchForTests(): void {
  usageLatched = false
}

export function isAgyUsageLatched(): boolean {
  return usageLatched
}

export class AntigravityFetcher {
  private loginStatus: 'logged-in' | 'logged-out' | 'unknown' = 'unknown'
  private logCallback: ((...args: unknown[]) => void) | null = null

  constructor(private readonly deps: AgyFetcherDeps = {}) {}

  setLogCallback(cb: (...args: unknown[]) => void): void { this.logCallback = cb }
  getLoginStatus(): 'logged-in' | 'logged-out' | 'unknown' { return this.loginStatus }
  private log(...args: unknown[]): void { this.logCallback?.(...args) }

  async fetchData(): Promise<AntigravityUsageData> {
    if (usageLatched) return this.finish({ fiveHour: null, weekly: null, status: 'disabled', version: null })

    let presence: AgyCredentialPresence
    try {
      presence = await (this.deps.checkCredentials ?? (() => detectAgyCredentials({
        platform: this.deps.platform,
        homeDir: this.deps.homeDir,
      })))()
    } catch (err) {
      this.log('agy: credential check failed', err instanceof Error ? err.message : err)
      return this.finish({ fiveHour: null, weekly: null, status: 'error', version: null })
    }
    if (presence === 'absent') return this.finish({ fiveHour: null, weekly: null, status: 'signed-out', version: null })
    if (presence === 'locked') return this.finish({ fiveHour: null, weekly: null, status: 'locked', version: null })

    const versionRun = await this.run(AGY_VERSION_ARGS, VERSION_TIMEOUT_MS)
    if (versionRun === 'missing') return this.finish({ fiveHour: null, weekly: null, status: 'cli-missing', version: null })
    if (!versionRun) return this.finish({ fiveHour: null, weekly: null, status: 'error', version: null })
    const version = versionRun.code === 0 ? parseAgyVersion(`${versionRun.stdout}\n${versionRun.stderr}`) : null
    if (!version || !agyVersionSupportsUsage(version)) {
      return this.finish({ fiveHour: null, weekly: null, status: 'version', version })
    }

    const usageRun = await this.run(AGY_USAGE_ARGS, USAGE_TIMEOUT_MS)
    if (usageRun === 'missing') return this.finish({ fiveHour: null, weekly: null, status: 'cli-missing', version: null })
    if (!usageRun) return this.finish({ fiveHour: null, weekly: null, status: 'error', version: null })
    const stdout = usageRun.stdout
    const reading = parseAgyUsageStdout(stdout)
    // A usage reply is kept for this cycle. Model-turn evidence still stops every later call.
    if (!reading && agyStdoutShowsModelTurn(stdout)) {
      usageLatched = true
      this.log('agy: usage output looked like a model turn; disabling further calls')
      return this.finish({ fiveHour: null, weekly: null, status: 'disabled', version: null })
    }
    if (agyStdoutShowsModelTurn(stdout)) {
      usageLatched = true
      this.log('agy: model-turn markers accompanied usage output; disabling further calls')
    }
    if (!reading) return this.finish({ fiveHour: null, weekly: null, status: 'error', version: null })
    if (!reading.fiveHour && !reading.weekly) {
      return this.finish({ fiveHour: null, weekly: null, status: 'empty', version: null })
    }
    return this.finish({ fiveHour: reading.fiveHour, weekly: reading.weekly, status: 'ok', version: null })
  }

  private finish(data: AntigravityUsageData): AntigravityUsageData {
    this.loginStatus = data.status === 'signed-out'
      ? 'logged-out'
      : data.status === 'cli-missing' || data.status === 'error'
        ? 'unknown'
        : 'logged-in'
    return data
  }

  private async run(args: readonly string[], timeout: number): Promise<CliRun | null> {
    if (this.deps.runCommand) {
      try { return await this.deps.runCommand(args) } catch { return null }
    }
    try {
      const launch = cliLaunch({
        name: 'agy',
        args,
        overrideEnv: 'AGY_BIN',
        platform: this.deps.platform,
        env: this.deps.env,
        extraPath: agyExtraPath(this.deps.homeDir),
        extraEnv: { ...AGY_PROBE_ENV },
        shimEnvKey: 'CLAUDE_USAGE_HUD_AGY_CMD',
      })
      return await runCli(launch, timeout)
    } catch (err) {
      if (err instanceof CliNotFoundError) return 'missing'
      this.log('agy: command failed', err instanceof Error ? err.message : err)
      return null
    }
  }
}

function agyExtraPath(home = homedir()): string[] {
  return [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), join(home, 'bin')]
}
