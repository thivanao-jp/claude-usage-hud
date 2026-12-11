import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class BrowserWindow {} }))

import { GitHubCopilotFetcher, parseCopilotUsageResponse } from './githubCopilotFetcher'

describe('Copilot usage parsing', () => {
  it('reads AI-credit premium_interactions, including fractional remaining', () => {
    const parsed = parseCopilotUsageResponse({
      copilot_plan: 'individual',
      quota_reset_date_utc: '2026-07-01T00:00:00Z',
      quota_snapshots: {
        premium_interactions: { entitlement: 3000, quota_remaining: 252.6, percent_remaining: 8.42 },
        chat: { entitlement: 10, remaining: 0, unlimited: false },
      },
    })
    expect(parsed).toMatchObject({
      planType: 'individual',
      limit: 3000,
      resetDate: '2026-07-01T00:00:00Z',
    })
    expect(parsed!.used).toBeCloseTo(2747.4)
    expect(parsed!.utilization).toBeCloseTo(91.58)
  })

  it('uses percent_remaining when remaining is omitted instead of inventing 100% used', () => {
    const parsed = parseCopilotUsageResponse({
      copilot_plan: 'pro',
      quota_snapshots: {
        premium_interactions: { entitlement: 500, percent_remaining: 40 },
      },
    })
    expect(parsed).toMatchObject({ used: 300, limit: 500, utilization: 60 })
  })

  it('returns null when a primary snapshot has no usable numbers', () => {
    expect(parseCopilotUsageResponse({
      quota_snapshots: {
        premium_interactions: { entitlement: 300 },
        chat: { entitlement: 10, remaining: 1 },
      },
    })).toBeNull()
  })

  it('uses chat when free_limited_copilot has an empty premium_interactions quota', () => {
    const parsed = parseCopilotUsageResponse({
      copilot_plan: 'individual',
      access_type_sku: 'free_limited_copilot',
      quota_reset_date: '2027-01-01',
      quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
      quota_snapshots: {
        chat: { has_quota: true, entitlement: 200, remaining: 200, quota_remaining: 200, percent_remaining: 100, unlimited: false },
        completions: { has_quota: true, entitlement: 2000, remaining: 2000, quota_remaining: 2000, percent_remaining: 100, unlimited: false },
        premium_interactions: { has_quota: false, entitlement: 0, remaining: 0, quota_remaining: 0, percent_remaining: 0, unlimited: false },
      },
    })
    expect(parsed).toEqual({
      used: 0,
      limit: 200,
      utilization: 0,
      resetDate: '2027-01-01T00:00:00.000Z',
      planType: 'individual',
    })
  })

  it('reports an unlimited primary quota instead of a smaller chat bucket', () => {
    expect(parseCopilotUsageResponse({
      copilot_plan: 'business',
      quota_snapshots: {
        premium_interactions: { unlimited: true, entitlement: 0 },
        chat: { entitlement: 50, remaining: 10 },
      },
    })).toMatchObject({ unlimited: true, utilization: 0, planType: 'business' })
  })

  it('still reads flat legacy fields and the quota_remaining alias', () => {
    expect(parseCopilotUsageResponse({
      plan: 'pro',
      quota_reset_date: '2026-08-01',
      ai_credits_entitlement: 100,
      ai_credits_used: 25,
    })).toMatchObject({ used: 25, limit: 100, utilization: 25, planType: 'pro', resetDate: '2026-08-01' })
  })
})

describe('GitHubCopilotFetcher token request', () => {
  it('calls copilot_internal/user with a User-Agent and does not mark a transport failure as logged out', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      copilot_plan: 'pro',
      quota_snapshots: { premium_interactions: { entitlement: 100, remaining: 80, percent_remaining: 80 } },
    }), { status: 200 }))
    const fetcher = new GitHubCopilotFetcher({
      allowBrowser: false,
      readToken: async () => 'gho_test',
      fetchImpl,
    })
    await expect(fetcher.fetchData()).resolves.toMatchObject({ used: 20, limit: 100, utilization: 20 })
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers)
    expect(headers.get('Authorization')).toBe('Bearer gho_test')
    expect(headers.get('User-Agent')).toBe('claude-usage-hud')
    expect(fetcher.getLoginStatus()).toBe('logged-in')
  })

  it('treats 401 as logged out only after the browser fallback is unavailable', async () => {
    const fetcher = new GitHubCopilotFetcher({
      allowBrowser: false,
      readToken: async () => 'stale',
      fetchImpl: async () => new Response('nope', { status: 401 }),
    })
    await expect(fetcher.fetchData()).resolves.toBeNull()
    expect(fetcher.getLoginStatus()).toBe('logged-out')
  })

  it('marks logged out when gh has no token and the browser fallback is disabled', async () => {
    const fetcher = new GitHubCopilotFetcher({
      allowBrowser: false,
      readToken: async () => null,
    })
    await expect(fetcher.fetchData()).resolves.toBeNull()
    expect(fetcher.getLoginStatus()).toBe('logged-out')
  })
})
