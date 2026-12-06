/**
 * Session-expiry detection and the single place that reacts to it.
 *
 * The backend rejects an unauthenticated request in two different shapes:
 *   - 401 with `{"error": "..."}` from the controllers that check `Principal` themselves;
 *   - a bare 403 emitted by Spring Security *before* the controller runs, whose body is the
 *     framework's default error page (`{"status":403,"error":"Forbidden","path":"..."}`).
 *
 * Only the second one used to be invisible to the web app: a token that expired mid-session
 * made every request answer 403, but the UI kept the stale token and merely printed the error
 * text, so the user had to log out and log in by hand. A 403 that carries a business error
 * message (an unverified email, for instance) is *not* an expiry and must keep its own text.
 */

/** Framework messages that mean "no authenticated principal", not a business rejection. */
const BARE_FORBIDDEN_MESSAGES = new Set(['forbidden', 'access denied'])

/** Only the endpoints that legitimately answer 401/403 without a session are exempt. */
const PUBLIC_AUTH_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/email/send-code',
  '/auth/email/verify'
])

/** Reactions run at most once per burst: several requests usually fail together. */
const NOTIFY_COOLDOWN_MS = 1000

type Listener = () => void

let listener: Listener | null = null
let lastNotifiedAt = 0

function errorMessageOf(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const raw = (body as { error?: unknown }).error
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * True when the response means the session is gone: no token, an expired token, or one revoked
 * server-side. Deliberately conservative — a 403 that names a business reason is not expiry.
 */
export function isSessionExpiredResponse(status: number | undefined, body?: unknown): boolean {
  if (status === 401) return true
  if (status !== 403) return false
  const message = errorMessageOf(body)
  if (!message) return true
  return BARE_FORBIDDEN_MESSAGES.has(message.toLowerCase())
}

/**
 * Same decision for the streaming client, which reads the body as text before parsing it.
 * An unparseable or empty body on a 403 is still the framework's rejection.
 */
export function isSessionExpiredText(status: number | undefined, text: string): boolean {
  if (status === 401) return true
  if (status !== 403) return false
  if (!text.trim()) return true
  try {
    return isSessionExpiredResponse(status, JSON.parse(text))
  } catch (e) {
    return true
  }
}

/** Public endpoints (login itself) answer an auth failure as "wrong password", not "expired". */
export function isPublicAuthRequest(url: string | undefined): boolean {
  if (!url) return false
  // Relative or absolute: compare the path after the API prefix.
  const path = url.replace(/^https?:\/\/[^/]+/i, '')
  return Array.from(PUBLIC_AUTH_PATHS).some(item => path.endsWith(item))
}

/** Registered once by main.ts; it clears credentials and redirects to the login page. */
export function setSessionExpiredHandler(handler: Listener | null) {
  listener = handler
}

/**
 * Announces an expired session. Returns false when the same burst already announced it, so
 * concurrent requests cannot stack redirects or double-logs-out.
 */
export function notifySessionExpired(): boolean {
  const now = Date.now()
  if (now - lastNotifiedAt < NOTIFY_COOLDOWN_MS) return false
  lastNotifiedAt = now
  if (listener) listener()
  return true
}

/** Test helper: forget the burst window and the registered handler. */
export function resetSessionExpiredState() {
  listener = null
  lastNotifiedAt = 0
}
