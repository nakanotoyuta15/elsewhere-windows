'use strict'

const { assertTrustedSender, validateRequest, redirectedRequest } = require('./security.cjs')
const MAX_ACTIVE_PER_WINDOW = 24
const CHUNK_BYTES = 64 * 1024
const IDLE_TIMEOUT_MS = 180_000
const MAX_LIFETIME_MS = 30 * 60_000

function installNetworkBridge(ipcMain, session) {
  const active = new Map()
  const keyFor = (event, id) => `${event.sender.id}:${id}`
  const getOwn = (event, id) => {
    assertTrustedSender(event)
    return active.get(keyFor(event, id))
  }
  const senderRecords = new Map()
  const releaseSender = (state) => {
    const record = state.senderRecord
    if (!record) return
    state.senderRecord = null
    record.states.delete(state)
    if (record.states.size === 0) {
      record.dispose()
      senderRecords.delete(record.sender)
    }
  }
  const stop = (state, reason) => {
    if (state.stopped) return
    if (reason && !state.sender.isDestroyed()) {
      state.sender.send('desktop:network-event', { id: state.id, type: 'error', message: reason.message || String(reason) })
    }
    state.stopped = true
    state.controller.abort(reason)
    state.release?.()
    clearTimeout(state.idleTimer)
    clearTimeout(state.lifetimeTimer)
    releaseSender(state)
    active.delete(state.key)
  }
  const getSenderRecord = (sender) => {
    let record = senderRecords.get(sender)
    if (record) return record
    const states = new Set()
    const stopAll = (reason) => {
      for (const state of [...states]) stop(state, reason)
    }
    const onDestroyed = () => stopAll(new Error('desktop-network-window-closed'))
    const onRendererGone = () => stopAll(new Error('desktop-network-renderer-gone'))
    const onNavigate = (details, _url, isInPlace, isMainFrame) => {
      const mainFrame = typeof details?.isMainFrame === 'boolean' ? details.isMainFrame : isMainFrame
      const sameDocument =
        typeof details?.isSameDocument === 'boolean' ? details.isSameDocument : isInPlace
      if (mainFrame && !sameDocument) stopAll(new Error('desktop-network-page-reloaded'))
    }
    sender.on('destroyed', onDestroyed)
    sender.on('render-process-gone', onRendererGone)
    sender.on('did-start-navigation', onNavigate)
    record = {
      sender,
      states,
      dispose: () => {
        sender.removeListener('destroyed', onDestroyed)
        sender.removeListener('render-process-gone', onRendererGone)
        sender.removeListener('did-start-navigation', onNavigate)
      },
    }
    senderRecords.set(sender, record)
    return record
  }
  const touch = (state) => {
    clearTimeout(state.idleTimer)
    state.idleTimer = setTimeout(() => stop(state, new Error('desktop-network-idle-timeout')), IDLE_TIMEOUT_MS)
  }
  const send = (state, data) => {
    if (!state.sender.isDestroyed() && !state.stopped) state.sender.send('desktop:network-event', { id: state.id, ...data })
  }

  ipcMain.handle('desktop:network-open', async (event, input) => {
    let state
    try {
    assertTrustedSender(event)
    const request = validateRequest(input)
    const key = keyFor(event, request.id)
    if (active.has(key)) throw new Error('desktop-network-duplicate-request')
    const count = [...active.values()].filter((s) => s.sender === event.sender).length
    if (count >= MAX_ACTIVE_PER_WINDOW) throw new Error('desktop-network-too-many-requests')
    state = { id: request.id, key, sender: event.sender, controller: new AbortController(), stopped: false, release: null, idleTimer: null, lifetimeTimer: null, senderRecord: null }
    const senderRecord = getSenderRecord(event.sender)
    senderRecord.states.add(state)
    state.senderRecord = senderRecord
    state.lifetimeTimer = setTimeout(() => stop(state, new Error('desktop-network-lifetime-timeout')), MAX_LIFETIME_MS)
    touch(state)
    active.set(key, state)

    try {
      let current = request
      let response
      for (let hop = 0; hop <= 5; hop++) {
        response = await session.fetch(current.url, {
          method: current.method,
          headers: current.headers,
          body: current.body === undefined ? undefined : new Uint8Array(current.body),
          signal: state.controller.signal,
          credentials: 'omit',
          redirect: 'manual',
          cache: 'no-store',
        })
        touch(state)
        if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.get('location')) break
        if (request.redirect === 'manual') break
        await response.body?.cancel()
        if (request.redirect === 'error') throw new Error('desktop-network-redirect-not-allowed')
        if (hop === 5) throw new Error('desktop-network-too-many-redirects')
        current = redirectedRequest(current, response.headers.get('location'), response.status)
      }
      const headers = [...response.headers.entries()].filter(([name]) => !['set-cookie', 'set-cookie2'].includes(name.toLowerCase()))
      const metadata = { status: response.status, statusText: response.statusText, headers, url: response.url || current.url, redirected: current.url !== request.url }
      const reader = response.body?.getReader()
      // Wait for renderer pull requests before crossing IPC. At most one chunk is in flight.
      state.release = null
      state.credits = 0
      const nextCredit = () => state.credits > 0
        ? (state.credits--, Promise.resolve())
        : new Promise((resolve) => { state.release = resolve })
      const pump = async () => {
        try {
          if (reader) {
            while (!state.stopped) {
              await nextCredit()
              state.release = null
              if (state.stopped) break
              let part
              do {
                part = await reader.read()
                touch(state)
              } while (!part.done && part.value.byteLength === 0 && !state.stopped)
              if (state.stopped) break
              if (part.done) break
              // A network read can exceed our IPC chunk size. Each subdivision consumes a credit.
              for (let offset = 0; offset < part.value.byteLength; offset += CHUNK_BYTES) {
                if (offset > 0) {
                  await nextCredit()
                  state.release = null
                  if (state.stopped) break
                }
                const bytes = part.value.slice(offset, offset + CHUNK_BYTES)
                send(state, { type: 'data', bytes: bytes.buffer })
              }
            }
          }
          if (!state.stopped) send(state, { type: 'end' })
        } catch (error) {
          send(state, { type: 'error', message: error instanceof Error ? error.message : String(error) })
        } finally {
          await reader?.cancel().catch(() => {})
          stop(state)
        }
      }
      // The invoke response establishes the renderer stream before the first pull credit arrives.
      void pump()
      return { ok: true, value: metadata }
    } catch (error) {
      stop(state)
      throw error
    }
    } catch (error) {
      if (state) stop(state)
      return { ok: false, error: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : 'Error' }
    }
  })

  ipcMain.on('desktop:network-pull', (event, id) => {
    try {
      const state = getOwn(event, id)
      if (!state || state.stopped) return
      touch(state)
      if (state.release) {
        const release = state.release
        state.release = null
        release()
      } else {
        state.credits = Math.min((state.credits || 0) + 1, 1)
      }
    } catch { /* Untrusted frames cannot control requests. */ }
  })
  ipcMain.on('desktop:network-cancel', (event, id) => {
    try {
      const state = getOwn(event, id)
      if (state) stop(state, new Error('desktop-network-cancelled'))
    } catch { /* Ignore untrusted frames. */ }
  })
  return () => { for (const state of active.values()) stop(state, new Error('desktop-network-exiting')) }
}

module.exports = { installNetworkBridge }
