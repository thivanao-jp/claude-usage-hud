import { describe, expect, it, beforeEach } from 'vitest'
import { combineAgyCredentialPresence, interpretMacKeychain } from './agyCredentials'
import { AntigravityFetcher, isAgyUsageLatched, resetAgySafetyLatchForTests } from './agyFetcher'
import { AGY_USAGE_ARGS, agyStdoutShowsModelTurn, agyVersionSupportsUsage, parseAgyUsageStdout, parseAgyVersion } from './agyUsage'

const usageLine = (buckets: unknown[]) => JSON.stringify({
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [{ name: 'Gemini', buckets }] } },
})

describe('agy usage parsing', () => {
  it('requires agy 1.1.11 before /usage is safe', () => {
    expect(parseAgyVersion('agy 1.1.10\n')).toBe('1.1.10')
    expect(agyVersionSupportsUsage('1.1.10')).toBe(false)
    expect(agyVersionSupportsUsage('1.1.11')).toBe(true)
    expect(agyVersionSupportsUsage('1.2.0')).toBe(true)
    expect(AGY_USAGE_ARGS).not.toContain('--disable-slash-commands')
    expect(AGY_USAGE_ARGS).toEqual(['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'])
  })

  it('picks the most constrained enabled bucket per window', () => {
    const parsed = parseAgyUsageStdout([
      'noise',
      usageLine([
        { id: 'a', window: '5h', remaining_fraction: 0.4, reset_time: '2026-12-11T18:00:00Z' },
        { id: 'b', window: '5h', remaining_fraction: 0.1, reset_time: '2026-12-11T19:00:00Z' },
        { id: 'off', window: '5h', remaining_fraction: 0, disabled: true, reset_time: '2026-12-11T19:00:00Z' },
        { id: 'w1', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-18T00:00:00Z' },
        { id: 'w2', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-12T00:00:00Z' },
        { id: 'other', window: 'daily', remaining_fraction: 0 },
        { id: 'bad', window: 'weekly', remaining_fraction: 'nope' },
      ]),
    ].join('\n'))
    expect(parsed?.fiveHour).toEqual({ utilization: 90, resetDate: '2026-12-11T19:00:00.000Z' })
    expect(parsed?.weekly).toEqual({ utilization: 50, resetDate: '2026-12-12T00:00:00.000Z' })
  })

  it('ignores a zero reset timestamp and non-usage envelopes', () => {
    const parsed = parseAgyUsageStdout(usageLine([
      { window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
    ]))
    expect(parsed?.weekly).toEqual({ utilization: 0, resetDate: null })
    expect(parseAgyUsageStdout('{"status":"SUCCESS","command":{"name":"other","data":{"groups":[]}}}')).toBeNull()
  })

  it('detects billed model-turn output', () => {
    expect(agyStdoutShowsModelTurn('{"num_turns":0}')).toBe(false)
    expect(agyStdoutShowsModelTurn('{"num_turns":1}')).toBe(true)
    expect(agyStdoutShowsModelTurn('{"denied_actions":[]}')).toBe(false)
    expect(agyStdoutShowsModelTurn('{"denied_actions":["bash"]}')).toBe(true)
    expect(agyStdoutShowsModelTurn('{"conversation_id":""}')).toBe(false)
    expect(agyStdoutShowsModelTurn('{"conversation_id":"abc"}')).toBe(true)
  })
})

describe('agy credential gate', () => {
  it('does not treat a locked macOS keychain as the file store', () => {
    expect(combineAgyCredentialPresence('darwin', 'locked', true)).toBe('locked')
    expect(combineAgyCredentialPresence('darwin', 'absent', true)).toBe('present')
    expect(combineAgyCredentialPresence('darwin', 'absent', false)).toBe('absent')
    expect(combineAgyCredentialPresence('darwin', 'unchecked', false)).toBe('locked')
  })

  it('accepts Windows Credential Manager or the token file', () => {
    expect(combineAgyCredentialPresence('win32', 'present', false)).toBe('present')
    expect(combineAgyCredentialPresence('win32', 'absent', true)).toBe('present')
    expect(combineAgyCredentialPresence('win32', 'absent', false)).toBe('absent')
    expect(combineAgyCredentialPresence('win32', 'unchecked', false)).toBe('locked')
  })

  it('maps the security exit status without prompting', () => {
    expect(interpretMacKeychain({ code: 44, timedOut: false, stdout: '' })).toBe('absent')
    expect(interpretMacKeychain({ code: 0, timedOut: false, stdout: 'keychain: "login.keychain"\n' })).toBe('present')
    expect(interpretMacKeychain({ code: 36, timedOut: false, stdout: '' })).toBe('locked')
    expect(interpretMacKeychain({ code: null, timedOut: true, stdout: '' })).toBe('locked')
  })
})

describe('AntigravityFetcher', () => {
  beforeEach(() => resetAgySafetyLatchForTests())

  it('does not spawn agy when credentials are absent or the keychain is locked', async () => {
    const calls: string[][] = []
    const signedOut = new AntigravityFetcher({
      checkCredentials: async () => 'absent',
      runCommand: async (args) => { calls.push([...args]); return { code: 0, stdout: '', stderr: '' } },
    })
    await expect(signedOut.fetchData()).resolves.toMatchObject({ status: 'signed-out' })
    const locked = new AntigravityFetcher({
      checkCredentials: async () => 'locked',
      runCommand: async (args) => { calls.push([...args]); return { code: 0, stdout: '', stderr: '' } },
    })
    await expect(locked.fetchData()).resolves.toMatchObject({ status: 'locked' })
    expect(calls).toEqual([])
    expect(signedOut.getLoginStatus()).toBe('logged-out')
    expect(locked.getLoginStatus()).toBe('logged-in')
  })

  it('stops before /usage when agy is older than 1.1.11', async () => {
    const calls: string[][] = []
    const fetcher = new AntigravityFetcher({
      checkCredentials: async () => 'present',
      runCommand: async (args) => {
        calls.push([...args])
        return { code: 0, stdout: '1.1.10', stderr: '' }
      },
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({ status: 'version', version: '1.1.10' })
    expect(calls).toEqual([['--version']])
  })

  it('runs /usage with auto-update disabled args and reads both windows', async () => {
    const calls: string[][] = []
    const fetcher = new AntigravityFetcher({
      checkCredentials: async () => 'present',
      runCommand: async (args) => {
        calls.push([...args])
        if (args[0] === '--version') return { code: 0, stdout: 'agy 1.2.11', stderr: '' }
        return {
          code: 0,
          stdout: usageLine([
            { window: '5h', remaining_fraction: 0.25, reset_time: '2026-12-11T12:00:00Z' },
            { window: 'weekly', remaining_fraction: 0.8, reset_time: '2026-12-18T00:00:00Z' },
          ]),
          stderr: '',
        }
      },
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({
      status: 'ok',
      fiveHour: { utilization: 75 },
      weekly: { utilization: 20 },
    })
    expect(calls[1]).toEqual([...AGY_USAGE_ARGS])
    expect(calls[1]).not.toContain('--disable-slash-commands')
  })

  it('latches and skips later calls when output includes a model turn', async () => {
    let runs = 0
    const fetcher = new AntigravityFetcher({
      checkCredentials: async () => 'present',
      runCommand: async (args) => {
        runs += 1
        if (args[0] === '--version') return { code: 0, stdout: '1.4.0', stderr: '' }
        return { code: 0, stdout: '{"num_turns":2,"conversation_id":"c1"}\n', stderr: '' }
      },
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({ status: 'disabled' })
    expect(isAgyUsageLatched()).toBe(true)
    await expect(fetcher.fetchData()).resolves.toMatchObject({ status: 'disabled' })
    expect(runs).toBe(2)
  })
})
