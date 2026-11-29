import { execFile } from 'node:child_process'
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { readAntigravityQuota } from './antigravity'
import type { GeminiStatus, GrokStatus, QuotaBar } from '../shared/extraQuotas'

export const grokFilename = 'grok-quota.json'

const WEEK_MS = 7 * 24 * 60 * 60_000

function usedOf(bucket: { fraction: number; reset: string | null } | undefined): QuotaBar | null {
  if (!bucket) return null
  return { used: Math.round((1 - bucket.fraction) * 10000) / 100, reset: bucket.reset }
}

/**
 * Gemini の5時間・週次（Antigravity CLI が通知する Gemini 群だけ。Claude / GPT 群は別枠なので含めない）。
 * 通知から10分以内なら取得済み、それより古ければ期限切れ、通知が一度も無ければ未取得。
 */
export async function readGeminiStatus(file: string, now = Date.now()): Promise<GeminiStatus> {
  const fresh = await readAntigravityQuota(file, now)
  if (fresh) {
    const fiveHour = usedOf(fresh.buckets['gemini-5h'])
    const weekly = usedOf(fresh.buckets['gemini-weekly'])
    if (fiveHour || weekly) return { state: 'ok', receivedAt: fresh.receivedAt, fiveHour, weekly }
    return { state: 'missing', receivedAt: fresh.receivedAt, fiveHour: null, weekly: null }
  }
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    const hadGemini = data?.buckets?.['gemini-5h'] || data?.buckets?.['gemini-weekly']
    if (data?.version === 1 && Number.isSafeInteger(data.receivedAt) && data.receivedAt <= now && hadGemini) {
      return { state: 'expired', receivedAt: data.receivedAt, fiveHour: null, weekly: null }
    }
  } catch { /* 未取得 */ }
  return { state: 'missing', receivedAt: null, fiveHour: null, weekly: null }
}

export interface GrokReading {
  used: number
  left: number
  reset: string
  at: string
}

function isReading(value: any): value is GrokReading {
  return value && Number.isFinite(value.used) && value.used >= 0 && value.used <= 100 &&
    typeof value.reset === 'string' && Number.isFinite(Date.parse(value.reset)) &&
    typeof value.at === 'string' && Number.isFinite(Date.parse(value.at))
}

/**
 * 取り込んだ Grok の週次枠。リセット時刻を過ぎたら期限切れ（値は出さない）。
 */
export async function readGrokStatus(file: string, now = Date.now()): Promise<GrokStatus> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (data?.version === 1 && (data.source === 'image' || data.source === 'text') && isReading(data.reading)) {
      const observedAt = Date.parse(data.reading.at)
      const reset = Date.parse(data.reading.reset)
      if (observedAt <= now && reset > observedAt && reset - observedAt <= WEEK_MS + 60_000) {
        if (reset <= now) return { state: 'expired', observedAt, source: data.source, weekly: null }
        return {
          state: 'ok', observedAt, source: data.source,
          weekly: { used: data.reading.used, reset: new Date(reset).toISOString() },
        }
      }
    }
  } catch { /* 未取得 */ }
  return { state: 'missing', observedAt: null, source: null, weekly: null }
}

export async function saveGrokReading(file: string, reading: GrokReading, source: 'image' | 'text'): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify({ version: 1, source, reading }), { mode: 0o600 })
  await chmod(tmp, 0o600)
  await rename(tmp, file)
}

export async function clearGrokReading(file: string): Promise<void> {
  await rm(file, { force: true })
}

/** 同梱の読取スクリプトを1回実行する。入力は標準入力だけで渡し、ファイルには残さない */
export function runGrokReader(script: string, kind: 'image' | 'text', input: Buffer | string, python = '/usr/bin/python3'): Promise<GrokReading | { error: string }> {
  return new Promise(resolve => {
    const child = execFile(python, ['-B', script, `--${kind}`], { timeout: 120_000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) { resolve({ error: 'unreadable' }); return }
      try {
        const out = JSON.parse(String(stdout))
        resolve(isReading(out) ? out : { error: typeof out?.error === 'string' ? out.error : 'unreadable' })
      } catch {
        resolve({ error: 'unreadable' })
      }
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}
