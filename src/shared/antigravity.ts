export const antigravityBuckets = ['gemini-5h', 'gemini-weekly', '3p-5h', '3p-weekly'] as const
export type AntigravityBucket = typeof antigravityBuckets[number]
export interface AntigravitySnapshot {
  receivedAt: number
  buckets: Partial<Record<AntigravityBucket, { fraction: number; reset: string | null }>>
}
