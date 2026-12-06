import { describe, expect, it } from 'vitest'
import {
  isPublicAuthRequest,
  isSessionExpiredResponse,
  isSessionExpiredText,
  notifySessionExpired,
  resetSessionExpiredState,
  setSessionExpiredHandler
} from '../src/utils/session'

/**
 * The shapes pinned here are the ones production actually returns (verified against the live
 * backend): `/api/v1/history` without a token answers a bare 403 whose body is the framework's
 * default error page, while an unverified email answers 403 with a business message.
 */
describe('isSessionExpiredResponse', () => {
  it('treats any 401 as an expired session', () => {
    expect(isSessionExpiredResponse(401, { error: '未登录' })).toBe(true)
    expect(isSessionExpiredResponse(401, undefined)).toBe(true)
  })

  it('treats the framework bare 403 as an expired session', () => {
    expect(isSessionExpiredResponse(403, { timestamp: 'x', status: 403, error: 'Forbidden', path: '/api/v1/history' })).toBe(true)
    expect(isSessionExpiredResponse(403, { error: 'Access Denied' })).toBe(true)
    expect(isSessionExpiredResponse(403, undefined)).toBe(true)
  })

  it('keeps a 403 that names a business reason out of the expiry path', () => {
    // This is the unverified-email rejection; bouncing the user to login would be wrong.
    const body = { error: '邮箱尚未认证，请先在「个人」页面完成邮箱认证后再使用翻译功能' }
    expect(isSessionExpiredResponse(403, body)).toBe(false)
  })

  it('ignores statuses that are not auth failures', () => {
    expect(isSessionExpiredResponse(400, { error: 'bad request' })).toBe(false)
    expect(isSessionExpiredResponse(500, { error: 'boom' })).toBe(false)
    expect(isSessionExpiredResponse(undefined, undefined)).toBe(false)
  })
})

describe('isSessionExpiredText', () => {
  const bareForbidden = JSON.stringify({ timestamp: 'x', status: 403, error: 'Forbidden', path: '/p' })

  it('agrees with the parsed form for real bodies', () => {
    expect(isSessionExpiredText(403, bareForbidden)).toBe(true)
    expect(isSessionExpiredText(403, JSON.stringify({ error: '邮箱尚未认证' }))).toBe(false)
    expect(isSessionExpiredText(401, '')).toBe(true)
  })

  it('treats an unparseable empty 403 as the framework rejection', () => {
    // A proxy may answer 403 with nothing at all; there is no business message to show.
    expect(isSessionExpiredText(403, '')).toBe(true)
    expect(isSessionExpiredText(403, '<html>Forbidden</html>')).toBe(true)
  })
})

describe('isPublicAuthRequest', () => {
  it('exempts the endpoints where 401 means "wrong password"', () => {
    expect(isPublicAuthRequest('/auth/login')).toBe(true)
    expect(isPublicAuthRequest('/api/v1/auth/login')).toBe(true)
    expect(isPublicAuthRequest('http://154.36.158.104/api/v1/auth/login')).toBe(true)
    expect(isPublicAuthRequest('/api/v1/auth/register')).toBe(true)
  })

  it('does not exempt authenticated endpoints', () => {
    expect(isPublicAuthRequest('/translate/stream')).toBe(false)
    expect(isPublicAuthRequest('/auth/me')).toBe(false)
    expect(isPublicAuthRequest(undefined)).toBe(false)
  })
})

describe('notifySessionExpired', () => {
  it('runs the handler once per burst so concurrent failures cannot stack redirects', () => {
    resetSessionExpiredState()
    let calls = 0
    setSessionExpiredHandler(() => { calls += 1 })

    expect(notifySessionExpired()).toBe(true)
    expect(notifySessionExpired()).toBe(false)
    expect(notifySessionExpired()).toBe(false)
    expect(calls).toBe(1)
    resetSessionExpiredState()
  })

  it('does nothing without a registered handler', () => {
    resetSessionExpiredState()
    expect(() => notifySessionExpired()).not.toThrow()
    resetSessionExpiredState()
  })
})
