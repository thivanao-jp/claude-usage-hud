import type { UsageWindow } from '../shared/usageProviders'

// Usage-envelope parsing adapted from stablyai/orca (MIT). See NOTICE.
// agy 1.1.10 and older treat `/usage` as a billed model turn. Never pass
// `--disable-slash-commands`: current agy then sends `/usage` as a prompt.

export const AGY_MIN_USAGE_VERSION = '1.1.11'
export const AGY_VERSION_ARGS = ['--version'] as const
export const AGY_USAGE_ARGS = ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'] as const
export const AGY_PROBE_ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } as const

export interface AgyWindows {
  fiveHour: UsageWindow | null
  weekly: UsageWindow | null
}

export function parseAgyVersion(text: string): string | null {
  const match = text.match(/(\d+)\.(\d+)\.(\d+)/)
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null
}

export function agyVersionSupportsUsage(version: string, min = AGY_MIN_USAGE_VERSION): boolean {
  const left = version.split('.').map(part => Number(part))
  const right = min.split('.').map(part => Number(part))
  for (let i = 0; i < 3; i++) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0)
    if (delta !== 0) return delta > 0
  }
  return true
}

/** A successful usage envelope, or null when stdout is not a `/usage` reply. */
export function parseAgyUsageStdout(stdout: string): AgyWindows | null {
  for (const value of jsonLines(stdout)) {
    const parsed = parseEnvelope(value)
    if (parsed) return parsed
  }
  return null
}

/**
 * Old agy builds answer `/usage` with a model turn (`num_turns`, `denied_actions`,
 * or a conversation id). That output must stop further calls.
 */
export function agyStdoutShowsModelTurn(stdout: string): boolean {
  return jsonLines(stdout).some(didRunModelTurn)
}

function parseEnvelope(value: unknown): AgyWindows | null {
  if (!isRecord(value) || value.status !== 'SUCCESS') return null
  const command = value.command
  if (!isRecord(command) || command.name !== 'usage') return null
  const data = command.data
  if (!isRecord(data) || !Array.isArray(data.groups)) return null
  let fiveHour: { used: number; reset: string | null } | null = null
  let weekly: { used: number; reset: string | null } | null = null
  for (const group of data.groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue
    for (const bucket of group.buckets) {
      const parsed = parseBucket(bucket)
      if (!parsed) continue
      if (parsed.window === '5h') fiveHour = moreConstrained(fiveHour, parsed)
      if (parsed.window === 'weekly') weekly = moreConstrained(weekly, parsed)
    }
  }
  return {
    fiveHour: fiveHour && { utilization: fiveHour.used, resetDate: fiveHour.reset },
    weekly: weekly && { utilization: weekly.used, resetDate: weekly.reset },
  }
}

function parseBucket(value: unknown): { window: '5h' | 'weekly'; used: number; reset: string | null } | null {
  if (!isRecord(value) || value.disabled === true) return null
  if (value.window !== '5h' && value.window !== 'weekly') return null
  if (typeof value.remaining_fraction !== 'number' || !Number.isFinite(value.remaining_fraction)) return null
  const used = Math.min(100, Math.max(0, Math.round((1 - value.remaining_fraction) * 100)))
  return { window: value.window, used, reset: resetIso(value.reset_time) }
}

function moreConstrained(
  current: { used: number; reset: string | null } | null,
  next: { used: number; reset: string | null },
): { used: number; reset: string | null } {
  if (!current || next.used > current.used) return next
  if (next.used < current.used) return current
  const nextReset = next.reset ? Date.parse(next.reset) : Number.POSITIVE_INFINITY
  const currentReset = current.reset ? Date.parse(current.reset) : Number.POSITIVE_INFINITY
  return nextReset < currentReset ? next : current
}

function resetIso(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || ms <= 0) return null
  return new Date(ms).toISOString()
}

function didRunModelTurn(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (typeof value.num_turns === 'number' && value.num_turns > 0) return true
  if (Array.isArray(value.denied_actions) && value.denied_actions.length > 0) return true
  return typeof value.conversation_id === 'string' && value.conversation_id.length > 0
}

function jsonLines(stdout: string): unknown[] {
  const values: unknown[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try { values.push(JSON.parse(trimmed)) } catch { /* log noise */ }
  }
  return values
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
