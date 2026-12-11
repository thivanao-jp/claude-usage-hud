import { isAbsolute, join } from 'path'
import { homedir } from 'os'

// Auth-file lookup adapted from stablyai/orca (MIT). See NOTICE.

const PREFERRED_ISSUER = 'https://auth.x.ai'
const CURSOR_SESSION_KEY = 'cursor::session'
const TOKEN_SKEW_MS = 5 * 60 * 1000

export interface GrokSession {
  accessToken: string
  userId: string | null
  expiresAtMs: number | null
}

export type GrokAuthReadResult =
  | { status: 'missing' }
  | { status: 'invalid' }
  | { status: 'ok'; session: GrokSession; cursorIssued: boolean; freshCursor: GrokSession | null }

/** `$GROK_HOME/auth.json` when GROK_HOME is absolute, otherwise `~/.grok/auth.json`. */
export function grokAuthPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const override = env.GROK_HOME?.trim()
  const root = override && isAbsolute(override) ? override : join(home, '.grok')
  return join(root, 'auth.json')
}

export function isGrokAccessTokenFresh(session: GrokSession, now = Date.now()): boolean {
  if (session.expiresAtMs == null) return true
  return session.expiresAtMs - now > TOKEN_SKEW_MS
}

export function parseGrokAuth(raw: string, now = Date.now()): GrokAuthReadResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { status: 'invalid' }
  }
  if (typeof parsed !== 'object' || parsed === null) return { status: 'invalid' }

  let preferredSeen = false
  let expiredPreferred: GrokSession | null = null
  let fallback: GrokSession | null = null
  let cursor: GrokSession | null = null

  for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
    const session = sessionFrom(entry)
    if (key === CURSOR_SESSION_KEY) {
      if (session) cursor = session
      continue
    }
    const preferred = key === PREFERRED_ISSUER || key.startsWith(`${PREFERRED_ISSUER}::`)
    if (preferred) preferredSeen = true
    if (!session) continue
    if (preferred) {
      if (isGrokAccessTokenFresh(session, now)) {
        return { status: 'ok', session, cursorIssued: false, freshCursor: null }
      }
      expiredPreferred ??= session
      continue
    }
    if (!fallback) fallback = session
  }

  const selected = expiredPreferred ?? (preferredSeen ? null : fallback)
  if (selected) {
    const freshCursor = !isGrokAccessTokenFresh(selected, now) && cursor && isGrokAccessTokenFresh(cursor, now) ? cursor : null
    return { status: 'ok', session: selected, cursorIssued: false, freshCursor }
  }
  if (cursor) {
    return {
      status: 'ok',
      session: cursor,
      cursorIssued: true,
      freshCursor: isGrokAccessTokenFresh(cursor, now) ? cursor : null,
    }
  }
  return { status: 'missing' }
}

function sessionFrom(value: unknown): GrokSession | null {
  if (typeof value !== 'object' || value === null) return null
  const entry = value as Record<string, unknown>
  if (typeof entry.key !== 'string' || entry.key.length === 0) return null
  return {
    accessToken: entry.key,
    userId: typeof entry.user_id === 'string' && entry.user_id.length > 0 ? entry.user_id : null,
    expiresAtMs: parseExpiry(entry.expires_at),
  }
}

function parseExpiry(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}
