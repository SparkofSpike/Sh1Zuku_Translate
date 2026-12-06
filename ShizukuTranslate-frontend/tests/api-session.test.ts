import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import api, { translateStream } from '../src/api'
import { resetSessionExpiredState, setSessionExpiredHandler } from '../src/utils/session'

/**
 * Exercises the real axios instance, not just the helpers: the interceptor is what actually
 * turns a bare 403 into a redirect. Adapter-injected responses keep this offline.
 */

const originalAdapter = api.defaults.adapter

function replyWith(status: number, data: unknown) {
  api.defaults.adapter = async (config) => {
    const error = Object.assign(new Error('Request failed with status code ' + status), {
      isAxiosError: true,
      config,
      response: { status, data, config, headers: {} }
    })
    throw error
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: () => 'test-token',
    setItem: () => {},
    removeItem: () => {}
  })
  resetSessionExpiredState()
})

afterEach(() => {
  api.defaults.adapter = originalAdapter
  resetSessionExpiredState()
  vi.unstubAllGlobals()
})

describe('api session-expiry interceptor', () => {
  it('announces an expiry when an authenticated call answers the framework bare 403', async () => {
    let calls = 0
    setSessionExpiredHandler(() => { calls += 1 })
    replyWith(403, { timestamp: 'x', status: 403, error: 'Forbidden', path: '/api/v1/history' })

    await expect(api.get('/history')).rejects.toBeTruthy()
    expect(calls).toBe(1)
  })

  it('does not bounce a failed login (that is a wrong password, not an expiry)', async () => {
    let calls = 0
    setSessionExpiredHandler(() => { calls += 1 })
    // Production answers 500 with this body for bad credentials today; 401 is the shape that
    // would matter if that ever changes.
    replyWith(401, { error: 'Invalid username or password' })

    await expect(api.post('/auth/login', { username: 'u', password: 'p' })).rejects.toBeTruthy()
    expect(calls).toBe(0)
  })

  it('leaves a business 403 (unverified email) alone', async () => {
    let calls = 0
    setSessionExpiredHandler(() => { calls += 1 })
    replyWith(403, { error: '邮箱尚未认证，请先在「个人」页面完成邮箱认证后再使用翻译功能' })

    await expect(api.get('/auth/me')).rejects.toBeTruthy()
    expect(calls).toBe(0)
  })

  it('ignores non-auth failures so a network blip cannot log the user out', async () => {
    let calls = 0
    setSessionExpiredHandler(() => { calls += 1 })
    replyWith(500, { error: 'boom' })

    await expect(api.get('/history')).rejects.toBeTruthy()
    expect(calls).toBe(0)
  })

  it('announces an expiry on the SSE path too (streamed translations use fetch, not axios)', async () => {
    // The stream client bypasses axios entirely, so the interceptor above never sees it.
    let calls = 0
    setSessionExpiredHandler(() => { calls += 1 })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ timestamp: 'x', status: 403, error: 'Forbidden', path: '/api/v1/translate/stream' }),
      { status: 403 })))

    let error = ''
    translateStream('source', 'm', null, undefined, undefined, 'zh-CN',
      () => {}, () => {}, message => { error = message })

    await vi.waitFor(() => expect(error).not.toBe(''))
    expect(calls).toBe(1)
    // The view still receives a message so its own error handling keeps working.
    expect(error).toContain('Forbidden')
  })
})
