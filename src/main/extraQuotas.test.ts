import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { quotaFilename } from './antigravity'
import { clearGrokReading, grokFilename, readGeminiStatus, readGrokStatus, runGrokReader, saveGrokReading } from './extraQuotas'

const now = Date.UTC(2026, 10, 29, 6, 0)
const inHours = (h: number) => new Date(now + h * 3600_000).toISOString()
let dir: string

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'hud-extra-')) })
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('Gemini (Antigravity CLI) status', () => {
  const file = () => join(dir, quotaFilename)

  it('shows only the Gemini buckets, as percent used', async () => {
    await writeFile(file(), JSON.stringify({ version: 1, receivedAt: now - 60_000, buckets: {
      'gemini-5h': { fraction: 0.25, reset: inHours(2) },
      'gemini-weekly': { fraction: 1, reset: inHours(-1) },
      '3p-5h': { fraction: 0.1, reset: inHours(2) },
      '3p-weekly': { fraction: 0.2, reset: inHours(50) },
    } }))
    const status = await readGeminiStatus(file(), now)
    expect(status).toEqual({
      state: 'ok', receivedAt: now - 60_000,
      fiveHour: { used: 75, reset: inHours(2) },
      weekly: { used: 0, reset: null },
    })
    expect(JSON.stringify(status)).not.toContain('3p')
  })

  it('reports expired after 10 minutes without exposing the old values', async () => {
    await writeFile(file(), JSON.stringify({ version: 1, receivedAt: now - 11 * 60_000, buckets: {
      'gemini-5h': { fraction: 0.25, reset: inHours(2) },
    } }))
    expect(await readGeminiStatus(file(), now)).toEqual({ state: 'expired', receivedAt: now - 11 * 60_000, fiveHour: null, weekly: null })
  })

  it('reports missing when nothing or only the Claude / GPT bucket was received', async () => {
    expect(await readGeminiStatus(file(), now)).toEqual({ state: 'missing', receivedAt: null, fiveHour: null, weekly: null })
    await writeFile(file(), JSON.stringify({ version: 1, receivedAt: now - 1000, buckets: { '3p-5h': { fraction: 0.5, reset: inHours(1) } } }))
    expect((await readGeminiStatus(file(), now)).state).toBe('missing')
    await writeFile(file(), JSON.stringify({ version: 1, receivedAt: now - 60 * 60_000, buckets: { '3p-5h': { fraction: 0.5, reset: inHours(1) } } }))
    expect((await readGeminiStatus(file(), now)).state).toBe('missing')
    await writeFile(file(), '{')
    expect((await readGeminiStatus(file(), now)).state).toBe('missing')
  })
})

describe('Grok imported weekly usage', () => {
  const file = () => join(dir, grokFilename)
  const reading = { used: 41, left: 59, reset: inHours(30), at: new Date(now - 5 * 60_000).toISOString() }

  it('keeps an imported value until its reset, then reports expired', async () => {
    await saveGrokReading(file(), reading, 'image')
    expect(((await stat(file())).mode & 0o777).toString(8)).toBe('600')
    expect(await readGrokStatus(file(), now)).toEqual({
      state: 'ok', observedAt: now - 5 * 60_000, source: 'image', weekly: { used: 41, reset: inHours(30) },
    })
    expect(await readGrokStatus(file(), now + 31 * 3600_000)).toEqual({
      state: 'expired', observedAt: now - 5 * 60_000, source: 'image', weekly: null,
    })
    await clearGrokReading(file())
    expect(await readGrokStatus(file(), now)).toEqual({ state: 'missing', observedAt: null, source: null, weekly: null })
  })

  it('rejects malformed or implausible files', async () => {
    for (const bad of [
      { version: 2, source: 'image', reading },
      { version: 1, source: 'manual', reading },
      { version: 1, source: 'text', reading: { ...reading, used: 140 } },
      { version: 1, source: 'text', reading: { ...reading, reset: inHours(24 * 9) } },
      { version: 1, source: 'text', reading: { ...reading, at: inHours(1) } },
    ]) {
      await writeFile(file(), JSON.stringify(bad))
      expect((await readGrokStatus(file(), now)).state).toBe('missing')
    }
  })
})

const script = join(__dirname, '../../resources/grok/grok_usage_reader.py')
// 実際に python3 を起動するので、負荷の高い CI では既定の5秒を超えることがある
describe.skipIf(process.platform !== 'darwin' || !existsSync('/usr/bin/python3'))('Grok reader (copied text)', { timeout: 30_000 }, () => {
  const soon = new Date(Date.now() + 2 * 86400_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const iso = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())} 14:25`

  it('reads the weekly total and the reset', async () => {
    const out = await runGrokReader(script, 'text', `Weekly usage\n41% used\nResets: ${iso}`)
    expect(out).toMatchObject({ used: 41, left: 59 })
    expect('reset' in out && out.reset.slice(0, 16)).toBe(`${iso.replace(' ', 'T')}`)
  })

  it('rejects breakdowns, remaining-only values and missing resets', async () => {
    expect(await runGrokReader(script, 'text', `Weekly usage\nGrok Build 17%\nCursor 9%\nResets: ${iso}`)).toEqual({ error: 'ambiguous' })
    expect(await runGrokReader(script, 'text', `Weekly usage\n59% remaining\nResets: ${iso}`)).toEqual({ error: 'ambiguous' })
    expect(await runGrokReader(script, 'text', 'Weekly usage\n41% used')).toEqual({ error: 'reset' })
    expect(await runGrokReader(script, 'text', '41% context window')).toEqual({ error: 'no-weekly' })
    expect(await runGrokReader(script, 'image', Buffer.from('not an image'))).toEqual({ error: expect.stringMatching(/image|no-ocr/) })
  })
})
