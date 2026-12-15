'use strict'

const path = require('node:path')
const { pathToFileURL } = require('node:url')

const APP_ORIGIN = 'app://elsewhere'
const MAX_REQUEST_BYTES = 64 * 1024 * 1024
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'MKCOL', 'PROPFIND'])

function isTrustedPage(raw) {
  try {
    const url = new URL(raw)
    return url.protocol === 'app:' && url.hostname === 'elsewhere' && !url.port && !url.username && !url.password
  } catch {
    return false
  }
}

function assertTrustedSender(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || !isTrustedPage(event.senderFrame.url)) {
    throw new Error('Only the local application may use desktop services')
  }
}

function assetFileUrl(raw, root) {
  const url = new URL(raw)
  if (!isTrustedPage(raw)) throw new Error('Invalid application origin')
  const pathname = decodeURIComponent(url.pathname)
  if (pathname.includes('\0') || pathname.includes('\\')) throw new Error('Invalid asset path')
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const base = path.resolve(root)
  const file = path.resolve(base, relative)
  const relation = path.relative(base, file)
  if (!relation || relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
    throw new Error('Asset path escapes application directory')
  }
  return pathToFileURL(file).href
}

function httpUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 16_384) throw new Error('Invalid request URL')
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error('Only HTTP(S) addresses without embedded passwords are supported')
  }
  return url
}

function validateRequest(input) {
  if (!input || typeof input !== 'object' || !/^[a-zA-Z0-9-]{16,80}$/.test(input.id)) {
    throw new Error('Invalid request identifier')
  }
  const url = httpUrl(input.url)
  const method = String(input.method || 'GET').toUpperCase()
  if (!METHODS.has(method)) throw new Error('Unsupported HTTP method')
  const headers = {}
  if (input.headers !== undefined && (!Array.isArray(input.headers) || input.headers.length > 128)) {
    throw new Error('Invalid request headers')
  }
  let headerBytes = 0
  for (const pair of input.headers || []) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
      throw new Error('Invalid request header')
    }
    const [key, value] = pair
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\r\n\0]/.test(value)) {
      throw new Error('Invalid request header')
    }
    headerBytes += key.length + value.length
    if (headerBytes > 65_536) throw new Error('Request headers are too large')
    const lower = key.toLowerCase()
    if (lower === 'host') {
      if (value !== url.host) throw new Error('Host header does not match URL')
      continue // Chromium supplies the exact host from the signed URL.
    }
    if (['connection', 'content-length', 'cookie', 'proxy-authorization', 'origin', 'referer', 'upgrade'].includes(lower) || lower.startsWith('sec-')) {
      continue
    }
    headers[lower] = value
  }
  const body = input.body
  if (body !== undefined && (!(body instanceof ArrayBuffer) || body.byteLength > MAX_REQUEST_BYTES)) {
    throw new Error('Request body exceeds the 64 MB desktop limit')
  }
  if ((method === 'GET' || method === 'HEAD') && body?.byteLength) throw new Error('This method cannot have a body')
  const redirect = input.redirect ?? 'follow'
  if (!['follow', 'error', 'manual'].includes(redirect)) throw new Error('Invalid redirect policy')
  return { id: input.id, url: url.href, method, headers, body, redirect }
}

function redirectedRequest(previous, location, status) {
  const next = httpUrl(new URL(location, previous.url).href)
  const old = httpUrl(previous.url)
  const crossOrigin = next.origin !== old.origin
  let headers = { ...previous.headers }
  if (crossOrigin) {
    // Public page GETs may follow a redirect. Never forward credentials, custom auth headers, or a request body.
    const safeHeaders = new Set(['accept', 'accept-language', 'content-language', 'content-type'])
    if (!['GET', 'HEAD'].includes(previous.method) || previous.body !== undefined || Object.keys(headers).some((name) => !safeHeaders.has(name.toLowerCase()))) {
      throw new Error('desktop-network-cross-origin-redirect-blocked')
    }
    headers = Object.fromEntries(Object.entries(headers).filter(([name]) => safeHeaders.has(name.toLowerCase())))
  }
  const changeToGet = (status === 303 && previous.method !== 'HEAD') || ([301, 302].includes(status) && previous.method === 'POST')
  if (changeToGet) {
    delete headers['content-type']
    delete headers['content-encoding']
  }
  return { ...previous, url: next.href, headers, ...(changeToGet ? { method: 'GET', body: undefined } : {}) }
}

module.exports = { APP_ORIGIN, MAX_REQUEST_BYTES, isTrustedPage, assertTrustedSender, assetFileUrl, httpUrl, validateRequest, redirectedRequest }
