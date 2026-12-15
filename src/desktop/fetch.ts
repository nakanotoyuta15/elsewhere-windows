import { desktop } from './bridge.js'
import { formatText } from '../elsewhere/text.js'
import { useSettings } from '../services/settings.js'

export type AppFetch = (input: string, init?: RequestInit) => Promise<Response>

const DESKTOP_ERROR_TEXT: Record<string, [string, string]> = {
  'desktop-network-too-many-requests': ['并行请求过多，请稍后重试。', 'Too many concurrent requests. Try again shortly.'],
  'desktop-network-idle-timeout': ['连接长时间没有响应，请重试。', 'The connection stopped responding. Please try again.'],
  'desktop-network-lifetime-timeout': ['单次请求超过 30 分钟，请重试。', 'A request exceeded 30 minutes. Please try again.'],
  'desktop-network-redirect-not-allowed': ['此接口不允许重定向，请在设置中填写最终服务地址。', 'This endpoint does not allow redirects. Enter the final service URL in settings.'],
  'desktop-network-too-many-redirects': ['服务器重定向次数过多。', 'Too many redirects from the server.'],
  'desktop-network-cross-origin-redirect-blocked': ['服务器重定向到了其他地址。为保护密钥和请求内容，请直接配置最终服务地址。', 'The server redirected to a different address. To protect your key and request content, configure the final service URL directly.'],
  'desktop-network-cancelled': ['请求已取消', 'Request cancelled'],
  'desktop-network-window-closed': ['窗口已关闭', 'Window closed'],
  'desktop-network-exiting': ['应用正在退出', 'Application is exiting'],
  'desktop-network-renderer-gone': ['渲染进程已退出', 'Renderer process exited'],
  'desktop-network-page-reloaded': ['页面已重新加载', 'Page reloaded'],
  'desktop-network-duplicate-request': ['请求标识重复', 'Duplicate request identifier'],
}
const translateDesktopError = (message: string): string => {
  const text = DESKTOP_ERROR_TEXT[message]
  if (!text) {return message}
  return formatText(useSettings.getState().locale, text[0], text[1])
}
const localizeDesktopError = (error: unknown): unknown => {
  if (!(error instanceof Error) || error.name === 'AbortError') {return error}
  const message = translateDesktopError(error.message)
  if (message === error.message) {return error}
  const localized = new Error(message)
  localized.name = error.name
  return localized
}
const browserFetch = globalThis.fetch as unknown as AppFetch
const MAX_REQUEST_BYTES = 64 * 1024 * 1024

/** Only application-owned HTTP calls use the bridge; assets keep normal browser semantics. */
export const desktopFetch: AppFetch = async (input, init) => {
  const bridge = desktop
  if (!bridge) {return browserFetch(input, init)}
  const request = new Request(input, init)
  if (!['http:', 'https:'].includes(new URL(request.url).protocol)) {return browserFetch(input, init)}
  const signal = request.signal
  const abortReason = () => signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
  if (signal.aborted) {throw abortReason()}
  const id = crypto.randomUUID()
  let body: ArrayBuffer | undefined
  if (request.body && request.method !== 'GET' && request.method !== 'HEAD') {
    // Let Request encode FormData and its matching Content-Type boundary together.
    body = await request.arrayBuffer()
    if (body.byteLength > MAX_REQUEST_BYTES) {throw new Error(formatText(useSettings.getState().locale, '附件或请求超过 Windows 版单次 64 MB 的限制。', 'Attachments or requests exceed the Windows build limit of 64 MB.'))}
  }
  if (signal.aborted) {throw abortReason()}
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let finished = false
  let unsubscribe: (() => void) | undefined
  let opened = false
  let pendingPull = false
  let rejectEarly: (reason: unknown) => void = () => {}
  const aborted = new Promise<never>((_resolve, reject) => { rejectEarly = reject })
  const cleanup = () => {
    signal.removeEventListener('abort', onAbort)
    unsubscribe?.()
    unsubscribe = undefined
  }
  const onAbort = () => {
    if (finished) {return}
    finished = true
    rejectEarly(abortReason())
    bridge.cancelRequest(id)
    controller?.error(abortReason())
    cleanup()
  }
  const stream = new ReadableStream<Uint8Array>({
    start(value) { controller = value },
    pull() {
      if (finished) {return}
      if (opened) {bridge.pullRequest(id)}
      else {pendingPull = true}
    },
    cancel() {
      if (finished) {return}
      finished = true
      bridge.cancelRequest(id)
      cleanup()
    },
  }, { highWaterMark: 0 })
  unsubscribe = bridge.onNetworkEvent((event) => {
    if (event.id !== id || finished) {return}
    if (event.type === 'data') {controller?.enqueue(new Uint8Array(event.bytes))}
    else {
      finished = true
      if (event.type === 'end') {controller?.close()}
      else {controller?.error(new Error(translateDesktopError(event.message)))}
      cleanup()
    }
  })
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (signal.aborted) {throw abortReason()}
    const metadata = await Promise.race([bridge.openRequest({
      id,
      url: request.url,
      method: request.method,
      headers: [...request.headers.entries()],
      redirect: request.redirect,
      ...(body === undefined ? {} : { body }),
    }), aborted])
    if (signal.aborted) {throw abortReason()}
    opened = true
    const noBody = request.method === 'HEAD' || [204, 205, 304].includes(metadata.status)
    if (noBody) {
      if (!finished) {
        finished = true
        bridge.cancelRequest(id)
        controller?.close()
      }
      cleanup()
    } else if (pendingPull && !finished) {bridge.pullRequest(id)}
    const response = new Response(noBody ? null : stream, {
      status: metadata.status,
      statusText: metadata.statusText,
      headers: metadata.headers,
    })
    Object.defineProperties(response, {
      url: { value: metadata.url },
      redirected: { value: metadata.redirected ?? false },
    })
    return response
  } catch (error) {
    finished = true
    bridge.cancelRequest(id)
    cleanup()
    throw localizeDesktopError(error)
  }
}

export const appFetch: AppFetch = (input, init) => desktopFetch(input, init)
