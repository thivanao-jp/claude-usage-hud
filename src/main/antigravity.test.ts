import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readAntigravityQuota, quotaFilename } from './antigravity'

const now = Date.UTC(2026, 0, 1)
const future = new Date(now + 60_000).toISOString()
const past = new Date(now - 60_000).toISOString()
let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hud-quota-'))
  file = join(dir, quotaFilename)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('Antigravity CLI notifications', () => {
  it.skipIf(process.platform !== 'darwin')('publishes only the supported fields and clears them on sign-out or format changes', async () => {
    const source = {
      product: 'antigravity', agent_state: 'idle', email: 'fixture@example.invalid',
      quota: {
        'gemini-5h': { remaining_fraction: 0.37, reset_time: future, privateMetadata: 'ignore' },
        '3p-weekly': { disabled: true, remaining_fraction: 1, reset_time: future },
        'gemini-weekly': { remaining_amount: 10, reset_time: future },
        extra: { remaining_fraction: 0.6, reset_time: future },
      },
    }
    const publish = async (input: string) => {
      const run = spawnSync('python3', ['resources/antigravity-statusline.py', file], { input })
      expect(run.status).toBe(0)
      return JSON.parse(await readFile(file, 'utf8'))
    }
    expect(await publish(JSON.stringify(source))).toEqual({
      version: 1, receivedAt: expect.any(Number), buckets: { 'gemini-5h': { fraction: 0.37, reset: future } },
    })
    for (const state of ['authenticating', 'error', 'initializing', 'unrecognized']) {
      expect((await publish(JSON.stringify({ ...source, agent_state: state }))).buckets).toEqual({})
    }
    expect((await publish('invalid JSON')).buckets).toEqual({})
  })
  it('accepts measured percentages, including zero and a fully available bucket with no upcoming reset', async () => {
    await writeFile(file, JSON.stringify({ version: 1, receivedAt: now, buckets: {
      'gemini-5h': { fraction: 0, reset: future },
      '3p-weekly': { fraction: 1, reset: past },
      '3p-5h': { fraction: 1, reset: future },
      unknown: { fraction: 0.5, reset: future },
    } }))
    expect((await readAntigravityQuota(file, now))?.buckets).toEqual({
      'gemini-5h': { fraction: 0, reset: future }, '3p-weekly': { fraction: 1, reset: null },
      '3p-5h': { fraction: 1, reset: null },
    })
    expect((await readAntigravityQuota(file, now + 60_000))?.buckets['gemini-5h']).toBeUndefined()
    expect(await readAntigravityQuota(file, now + 600_000)).toBeNull()
    expect(await readAntigravityQuota(file, now - 1)).toBeNull()
  })

  it('withholds missing, malformed, or changed data', async () => {
    expect(await readAntigravityQuota(file, now)).toBeNull()
    await writeFile(file, '{')
    expect(await readAntigravityQuota(file, now)).toBeNull()
    await writeFile(file, JSON.stringify({ version: 2, receivedAt: now, buckets: {} }))
    expect(await readAntigravityQuota(file, now)).toBeNull()
    await writeFile(file, JSON.stringify({ version: 1, receivedAt: now, buckets: {
      'gemini-weekly': { fraction: '0.5', reset: future },
      'gemini-5h': { fraction: -1, reset: future },
      '3p-5h': { fraction: 0.5, reset: 'invalid' },
      '3p-weekly': { fraction: 0.5, reset: past },
    } }))
    expect((await readAntigravityQuota(file, now))?.buckets).toEqual({})
  })
})
