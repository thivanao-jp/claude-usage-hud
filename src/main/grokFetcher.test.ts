import { describe, expect, it, beforeEach } from 'vitest'
import { join } from 'path'
import { grokAuthPath, isGrokAccessTokenFresh, parseGrokAuth } from './grokAuth'
import { GrokFetcher, resetGrokCliSupportForTests } from './grokFetcher'
import { mapGrokBillingWindows, parseGrokCliUsage, resolveGrokBillingConfig } from './grokUsage'

const NOW = Date.parse('2026-12-11T00:00:00Z')
const FRESH = '2026-12-11T02:00:00Z'
const STALE = '2026-12-10T00:00:00Z'

describe('Grok auth file', () => {
  it('uses an absolute GROK_HOME and otherwise ~/.grok/auth.json', () => {
    expect(grokAuthPath({ GROK_HOME: '/tmp/grok-home' }, '/home/me')).toBe(join('/tmp/grok-home', 'auth.json'))
    expect(grokAuthPath({ GROK_HOME: 'relative' }, '/home/me')).toBe(join('/home/me', '.grok', 'auth.json'))
    expect(grokAuthPath({}, '/home/me')).toBe(join('/home/me', '.grok', 'auth.json'))
  })

  it('prefers a fresh https://auth.x.ai entry, including suffixed keys', () => {
    const raw = JSON.stringify({
      'https://accounts.example': { key: 'other', expires_at: FRESH },
      'https://auth.x.ai::team': { key: 'xai-token', user_id: 'user-1', expires_at: FRESH },
    })
    const auth = parseGrokAuth(raw, NOW)
    expect(auth).toMatchObject({ status: 'ok', session: { accessToken: 'xai-token', userId: 'user-1' }, cursorIssued: false })
  })

  it('does not treat a tokenless file as a hard error', () => {
    expect(parseGrokAuth(JSON.stringify({ 'https://auth.x.ai': { user_id: 'x' } }), NOW)).toEqual({ status: 'missing' })
    expect(parseGrokAuth('{', NOW)).toEqual({ status: 'invalid' })
  })

  it('keeps an expired xAI session and offers a fresh cursor session for the CLI fallback', () => {
    const auth = parseGrokAuth(JSON.stringify({
      'https://auth.x.ai': { key: 'old', expires_at: STALE },
      'cursor::session': { key: 'cursor-token', expires_at: FRESH },
    }), NOW)
    expect(auth).toMatchObject({
      status: 'ok',
      cursorIssued: false,
      session: { accessToken: 'old' },
      freshCursor: { accessToken: 'cursor-token' },
    })
    if (auth.status === 'ok') {
      expect(isGrokAccessTokenFresh(auth.session, NOW)).toBe(false)
      expect(isGrokAccessTokenFresh(auth.freshCursor!, NOW)).toBe(true)
    }
  })

  it('recognizes a cursor-issued sign-in when no xAI entry exists', () => {
    const auth = parseGrokAuth(JSON.stringify({ 'cursor::session': { key: 'cursor-token', expires_at: FRESH } }), NOW)
    expect(auth).toMatchObject({ status: 'ok', cursorIssued: true, session: { accessToken: 'cursor-token' } })
  })
})

describe('Grok billing parse', () => {
  it('reads creditUsagePercent and the period end without inventing 0%', () => {
    const config = resolveGrokBillingConfig({
      config: {
        creditUsagePercent: 42,
        currentPeriod: { end: '2026-12-18T00:00:00Z' },
        subscriptionTier: 'pro',
      },
    })
    expect(mapGrokBillingWindows(config!)).toEqual({
      weekly: { utilization: 42, resetDate: '2026-12-18T00:00:00Z' },
      monthly: null,
      planType: 'pro',
    })

    const free = resolveGrokBillingConfig({ subscriptionTier: 'free', billingPeriodEnd: '2026-12-18T00:00:00Z' })
    expect(mapGrokBillingWindows(free!).weekly).toBeNull()
  })

  it('maps unified monthly spend and falls back to billingPeriodEnd', () => {
    const windows = mapGrokBillingWindows({
      monthlyLimit: { val: '20' },
      used: { val: 5 },
      billingPeriodEnd: '2027-01-01T00:00:00Z',
      isUnifiedBillingUser: true,
    })
    expect(windows.monthly).toEqual({ utilization: 25, resetDate: '2027-01-01T00:00:00Z' })
    expect(windows.weekly).toBeNull()
  })

  it('parses grok usage --json for weekly and monthly periods', () => {
    expect(parseGrokCliUsage('log\n{"status":"ok","plan":"pro","period":"weekly","usedPercent":12,"resetsAt":"2026-12-18T00:00:00Z"}\n')).toEqual({
      weekly: { utilization: 12, resetDate: '2026-12-18T00:00:00Z' },
      monthly: null,
      planType: 'pro',
    })
    expect(parseGrokCliUsage('{"status":"ok","period":"monthly","usedPercent":80}')).toMatchObject({ weekly: null, monthly: { utilization: 80 } })
    expect(parseGrokCliUsage('{"status":"error"}')).toBeNull()
  })
})

describe('GrokFetcher', () => {
  beforeEach(() => resetGrokCliSupportForTests())

  it('does not call billing when the auth file is missing', async () => {
    const fetcher = new GrokFetcher({
      readAuthFile: async () => { const err = new Error('missing') as NodeJS.ErrnoException; err.code = 'ENOENT'; throw err },
      fetchImpl: async () => { throw new Error('should not fetch') },
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({ status: 'signed-out', weekly: null })
    expect(fetcher.getLoginStatus()).toBe('logged-out')
  })

  it('reports an expired xAI token instead of requesting billing', async () => {
    const calls: string[] = []
    const fetcher = new GrokFetcher({
      now: () => NOW,
      readAuthFile: async () => JSON.stringify({ 'https://auth.x.ai': { key: 'old', expires_at: STALE } }),
      fetchImpl: async () => { calls.push('fetch'); return new Response('{}') },
      runUsageCli: async () => { calls.push('cli'); return 'missing' },
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({ status: 'expired' })
    expect(calls).toEqual([])
  })

  it('uses grok usage --json for a cursor session and does not hit billing', async () => {
    const urls: string[] = []
    const fetcher = new GrokFetcher({
      now: () => NOW,
      readAuthFile: async () => JSON.stringify({ 'cursor::session': { key: 'cursor-token', user_id: 'u', expires_at: FRESH } }),
      fetchImpl: async (input) => { urls.push(String(input)); return new Response('{}') },
      runUsageCli: async () => ({ code: 0, stdout: '{"status":"ok","usedPercent":33,"period":"weekly","resetsAt":"2026-12-18T00:00:00Z"}', stderr: '' }),
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({
      status: 'ok',
      weekly: { utilization: 33, resetDate: '2026-12-18T00:00:00Z' },
    })
    expect(urls).toEqual([])
    expect(fetcher.getLoginStatus()).toBe('logged-in')
  })

  it('sends the Grok CLI headers and does not fabricate 0% when percent is omitted', async () => {
    const seen: { url: string; headers: Headers }[] = []
    const fetcher = new GrokFetcher({
      now: () => NOW,
      env: { GROK_CLI_CHAT_PROXY_BASE_URL: 'https://proxy.example/v1' },
      readAuthFile: async () => JSON.stringify({ 'https://auth.x.ai': { key: 'token', user_id: 'user-7', expires_at: FRESH } }),
      fetchImpl: async (input, init) => {
        seen.push({ url: String(input), headers: new Headers(init?.headers) })
        const credits = String(input).includes('format=credits')
        const body = credits
          ? { config: { subscriptionTier: 'free' } }
          : { monthlyLimit: { val: '10' }, used: { val: '4' }, billingPeriodEnd: '2027-01-01T00:00:00Z' }
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      },
    })
    const data = await fetcher.fetchData()
    expect(data).toMatchObject({
      status: 'ok',
      weekly: null,
      monthly: { utilization: 40, resetDate: '2027-01-01T00:00:00Z' },
      planType: 'free',
    })
    expect(seen[0]?.headers.get('Authorization')).toBe('Bearer token')
    expect(seen[0]?.headers.get('X-XAI-Token-Auth')).toBe('xai-grok-cli')
    expect(seen[0]?.headers.get('x-userid')).toBe('user-7')
    expect(seen.map(call => call.url)).toEqual([
      'https://proxy.example/v1/billing?format=credits',
      'https://proxy.example/v1/billing',
    ])
  })

  it('marks a credits response with no percentage as unavailable', async () => {
    const fetcher = new GrokFetcher({
      now: () => NOW,
      readAuthFile: async () => JSON.stringify({ 'https://auth.x.ai': { key: 'token', expires_at: FRESH } }),
      fetchImpl: async () => new Response(JSON.stringify({ config: { subscriptionTier: 'free' } }), { status: 200 }),
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({ status: 'unavailable', weekly: null, monthly: null })
    expect(fetcher.getLoginStatus()).toBe('logged-in')
  })

  it('does not write the access token or CLI stderr into logs', async () => {
    const lines: string[] = []
    const fetcher = new GrokFetcher({
      now: () => NOW,
      readAuthFile: async () => JSON.stringify({
        'cursor::session': { key: 'super-secret-token', expires_at: FRESH },
      }),
      runUsageCli: async () => { throw new Error('auth failed super-secret-token') },
    })
    fetcher.setLogCallback((...args) => lines.push(args.map(arg => String(arg)).join(' ')))
    await fetcher.fetchData()
    expect(lines.join('\n')).not.toContain('super-secret-token')
  })

  it('turns HTTP 401 into an expired sign-in', async () => {
    const fetcher = new GrokFetcher({
      now: () => NOW,
      readAuthFile: async () => JSON.stringify({ 'https://auth.x.ai': { key: 'token', expires_at: FRESH } }),
      fetchImpl: async () => new Response('nope', { status: 401 }),
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({ status: 'expired' })
    expect(fetcher.getLoginStatus()).toBe('logged-out')
  })
})
