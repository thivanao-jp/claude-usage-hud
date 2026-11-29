import { readFile } from 'node:fs/promises'
import { antigravityBuckets, type AntigravitySnapshot } from '../shared/antigravity'

const MAX_AGE_MS = 10 * 60_000
export const quotaFilename = 'antigravity-quota.json'

export async function readAntigravityQuota(file: string, now = Date.now()): Promise<AntigravitySnapshot | null> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (data?.version !== 1 || !Number.isSafeInteger(data.receivedAt) ||
        data.receivedAt > now || now - data.receivedAt >= MAX_AGE_MS) return null
    const buckets: AntigravitySnapshot['buckets'] = {}
    for (const key of antigravityBuckets) {
      const row = data.buckets?.[key]
      if (!row || !Number.isFinite(row.fraction) || row.fraction < 0 || row.fraction > 1) continue
      if (typeof row.reset !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(row.reset)) continue
      const reset = Date.parse(row.reset)
      if (!Number.isFinite(reset)) continue
      // The CLI also emits past reset dates for a fully available bucket.
      // A reset crossed after receipt requires a fresh observation.
      if (reset <= now && !(row.fraction === 1 && reset <= data.receivedAt)) continue
      // /usage reports "Quota available" for full buckets, even if a date is present.
      buckets[key] = { fraction: row.fraction, reset: row.fraction === 1 ? null : new Date(reset).toISOString() }
    }
    return { receivedAt: data.receivedAt, buckets }
  } catch {
    return null
  }
}
