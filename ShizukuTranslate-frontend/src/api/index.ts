import axios from 'axios'
import type { AxiosResponse } from 'axios'
import type { PixivExtractResponse, PixivNovelResponse, PixivSearchItem, TranslateRequest, TranslateResponse } from '../types'
import { isSessionExpiredResponse, isSessionExpiredText, isPublicAuthRequest, notifySessionExpired } from '../utils/session'

const api = axios.create({
  baseURL: (import.meta.env.VITE_API_BASE_URL as string) || 'http://localhost:5566/api/v1'
})

api.interceptors.request.use(config => {
  const token = localStorage.getItem('token')
  if (token) {
    config.headers.Authorization = 'Bearer ' + token
  }
  return config
})

/**
 * A stored token that expired or was revoked makes every authenticated endpoint answer 401/403.
 * Instead of leaving the dead token in place, announce the expiry once so the app can clear the
 * credentials and send the user to the login page. The rejection still propagates, so each
 * calling view keeps its own error handling.
 */
api.interceptors.response.use(
  response => response,
  error => {
    const status = error?.response?.status as number | undefined
    if (isSessionExpiredResponse(status, error?.response?.data) && !isPublicAuthRequest(error?.config?.url)) {
      notifySessionExpired()
    }
    return Promise.reject(error)
  }
)

export function translateImages(files: File[], request: TranslateRequest, signal?: AbortSignal) {
  const formData = new FormData()
  // Repeated `images` fields: the backend appends them to one multimodal request in this order.
  for (const file of files) formData.append('images', file)
  formData.append('request', new Blob([JSON.stringify(request)], { type: 'application/json' }))
  return api.post<TranslateResponse>('/translate/image', formData, { headers: { 'Content-Type': 'multipart/form-data' }, signal })
}

interface SseState {
  /** Set by a terminal event, so an aborted or truncated stream is not reported twice. */
  doneReceived: boolean
}

/**
 * Progress event of the long-novel pipeline ({@code stage} non-empty) or a plain stream status
 * hint like {@code ai-connected}. Stages: extract → translate → audit.
 */
export interface SseStatus {
  status?: string
  stage?: string
  detail?: string
  current?: number
  total?: number
  count?: number
}

/**
 * Reads one SSE body and forwards its events. Malformed records are ignored: a single bad
 * chunk must not kill an otherwise healthy stream.
 */
async function consumeSseStream(
  response: Response,
  state: SseState,
  onToken: (token: string) => void,
  onDone: (response: TranslateResponse) => void,
  onError: (error: string) => void,
  onStatus?: (status: SseStatus) => void
) {
  const reader = response.body?.getReader()
  if (!reader) { onError('Stream not supported'); state.doneReceived = true; return }
  const decoder = new TextDecoder()
  let buffer = ''

  const processLine = (line: string) => {
    if (!line.startsWith('data:')) return
    const data = line.slice(line.indexOf(':') + 1).trim()
    if (!data) return
    try {
      const parsed = JSON.parse(data)
      if (typeof parsed.token === 'string') onToken(parsed.token)
      if (parsed.done) { state.doneReceived = true; onDone(parsed as unknown as TranslateResponse) }
      if (parsed.error) { state.doneReceived = true; onError(parsed.error) }
      if (onStatus && !parsed.done && !parsed.error && (parsed.stage || typeof parsed.status === 'string')) {
        onStatus(parsed as SseStatus)
      }
    } catch (e) {
      // Ignore malformed SSE records and continue consuming the stream.
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const line of lines) processLine(line)
  }

  // Process a final event even if the server closes without a trailing
  // newline; otherwise a final `done` record can be lost.
  buffer += decoder.decode()
  if (buffer) processLine(buffer)
}

/**
 * POSTs a request and consumes the SSE answer. Shared by both streaming endpoints so the
 * text and image paths cannot drift apart in error or cancellation behaviour.
 */
function streamPost(
  url: string,
  init: RequestInit,
  onToken: (token: string) => void,
  onDone: (response: TranslateResponse) => void,
  onError: (error: string) => void,
  onStatus?: (status: SseStatus) => void
): AbortController {
  const controller = new AbortController()
  const state: SseState = { doneReceived: false }

  fetch(url, { ...init, signal: controller.signal })
    .then(async response => {
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        // A token that expired mid-session turns every authenticated call into a bare 403;
        // handing that to the view as a translation error leaves the user stuck until they
        // log out by hand. Announce the expiry so the app can send them to the login page.
        const expired = isSessionExpiredText(response.status, text)
        if (expired && !isPublicAuthRequest(url)) notifySessionExpired()
        // The backend reports failures as `{"error": "..."}`; show that message rather
        // than a raw status/body pair when it is available.
        let message = 'SSE error ' + response.status
        try {
          const parsed = JSON.parse(text)
          if (parsed && typeof parsed.error === 'string' && parsed.error) message = parsed.error
          else if (text) message += ': ' + text
        } catch (e) {
          if (text) message += ': ' + text
        }
        state.doneReceived = true
        onError(message)
        return
      }
      await consumeSseStream(response, state, onToken, onDone, onError, onStatus)
      if (!state.doneReceived) onError('翻译流意外中断，请重试')
    })
    .catch((err: unknown) => {
      // Abort is the expected cancellation path from the web UI, not an
      // error that should overwrite the user's cleared state.
      if (!state.doneReceived && !controller.signal.aborted) {
        onError(err instanceof Error ? err.message : 'Stream request failed')
      }
    })

  return controller
}

export function translateStream(
  sourceText: string,
  model: string | undefined,
  modelProfileId: number | null | undefined,
  customPrompt: string | undefined,
  presets: string[] | undefined,
  targetLanguage: string | undefined,
  onToken: (token: string) => void,
  onDone: (response: TranslateResponse) => void,
  onError: (error: string) => void,
  /** Re-translate: bypass both the personal cache and other users' shared translations. */
  skipCache: boolean = false,
  /** requestId of the result being re-translated; lets the backend link old and new for feedback. */
  retranslatedFrom?: string,
  /** Super-long-novel term correction: slower, but keeps coined terms consistent across chunks. */
  novelTermFix: boolean = false,
  /**
   * DeepSeek thinking mode: 'enabled' asks the model to reason before translating (slower,
   * higher quality). Omitted keeps the server's fast-path default.
   */
  thinkingType?: 'enabled' | 'disabled',
  /** Receives long-novel pipeline progress (extract / translate / audit stages). */
  onStatus?: (status: SseStatus) => void
): AbortController {
  const token = localStorage.getItem('token')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) {
    headers['Authorization'] = 'Bearer ' + token
  }

  return streamPost(api.defaults.baseURL + '/translate/stream', {
    method: 'POST',
    headers,
    body: JSON.stringify({ sourceText, model, modelProfileId, customPrompt, presets, targetLanguage, skipCache, retranslatedFrom, novelTermFix, thinkingType } as TranslateRequest)
  }, onToken, onDone, onError, onStatus)
}

/**
 * Streaming image translation. The upload is multipart (repeated `images` fields, same shape as
 * the non-streaming endpoint) and the answer arrives as SSE, so pages render while the model is
 * still translating the rest. No explicit Content-Type header: the browser has to add the
 * multipart boundary itself.
 */
export function translateImagesStream(
  files: File[],
  request: TranslateRequest,
  onToken: (token: string) => void,
  onDone: (response: TranslateResponse) => void,
  onError: (error: string) => void
): AbortController {
  const formData = new FormData()
  for (const file of files) formData.append('images', file)
  formData.append('request', new Blob([JSON.stringify(request)], { type: 'application/json' }))
  const token = localStorage.getItem('token')
  const headers: Record<string, string> = {}
  if (token) {
    headers['Authorization'] = 'Bearer ' + token
  }

  return streamPost(api.defaults.baseURL + '/translate/image/stream', {
    method: 'POST',
    headers,
    body: formData
  }, onToken, onDone, onError)
}

/**
 * Imports a Pixiv novel's text by work URL, so the translate box can be filled without
 * opening Pixiv first. The backend proxies Pixiv's AJAX endpoint and strips its control tags.
 */
export function importPixivNovel(url: string) {
  return api.get<PixivNovelResponse>('/pixiv/novel', { params: { url }, timeout: 45000 })
}

/**
 * Searches Pixiv works by keyword. Used by the screenshot-import flow to turn "what the vision
 * model read off the screenshots" into a list of importable works.
 */
export function searchPixivNovels(keyword: string, mode: 'tag' | 'title' = 'tag') {
  return api.get<PixivSearchItem[]>('/pixiv/search', { params: { keyword, mode }, timeout: 45000 })
}

/**
 * Reads title / author / tags / summary out of up to three screenshots through the vision model.
 * Requires a signed-in, email-verified account (the backend answers 401 / 403 otherwise).
 */
export function extractPixivNovelInfo(images: File[]) {
  const formData = new FormData()
  // Repeated `images` fields: the backend appends them to one vision request in this order.
  for (const image of images) formData.append('images', image)
  return api.post<PixivExtractResponse>('/pixiv/extract', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 90000
  })
}

export function sendEmailCode(email: string) {
  return api.post('/auth/email/send-code', { email })
}

export function verifyEmail(email: string, code: string) {
  return api.post('/auth/email/verify', { email, code })
}

export default api
