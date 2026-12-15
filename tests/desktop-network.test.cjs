'use strict'
const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { installNetworkBridge } = require('../electron/network.cjs')

const request = (patch = {}) => ({
  id: '12345678-1234-1234-1234-123456789abc',
  url: 'https://public.test/data',
  method: 'GET',
  headers: [],
  redirect: 'follow',
  ...patch,
})
const frame = { url: 'app://elsewhere/index.html' }
const makeHarness = (fetch) => {
  const handlers = new Map()
  const listeners = new Map()
  const events = []
  const senderListeners = new Map()
  const addSenderListener = (name, callback) => {
    const set = senderListeners.get(name) ?? new Set()
    set.add(callback)
    senderListeners.set(name, set)
  }
  const sender = {
    id: 7,
    mainFrame: frame,
    isDestroyed: () => false,
    on: addSenderListener,
    once: addSenderListener,
    removeListener: (name, callback) => senderListeners.get(name)?.delete(callback),
    send: (channel, payload) => events.push({ channel, ...payload }),
  }
  const ipc = {
    handle: (channel, handler) => handlers.set(channel, handler),
    on: (channel, handler) => listeners.set(channel, handler),
  }
  const stop = installNetworkBridge(ipc, { fetch })
  const event = { sender, senderFrame: frame }
  return {
    openRaw: (input) => handlers.get('desktop:network-open')(event, input),
    openAs: (eventOverride, input) => handlers.get('desktop:network-open')(eventOverride, input),
    open: async (input) => {
      const result = await handlers.get('desktop:network-open')(event, input)
      if (!result?.ok) {
        const error = new Error(result?.error || 'Desktop operation failed')
        if (result?.name) error.name = result.name
        throw error
      }
      return result.value
    },
    pull: (id) => listeners.get('desktop:network-pull')(event, id),
    cancel: (id) => listeners.get('desktop:network-cancel')(event, id),
    emitSender: (name, ...args) => {
      for (const callback of [...(senderListeners.get(name) ?? [])]) callback(...args)
    },
    listenerCount: (name) => senderListeners.get(name)?.size ?? 0,
    sender,
    events,
    stop,
  }
}
const waitFor = async (condition) => {
  for (let i = 0; i < 50; i++) {
    if (condition()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.fail('Timed out waiting for a network bridge event')
}

describe('Electron network IPC bridge', () => {
  it('uses isolated no-cookie requests and backpressures response bytes', async () => {
    const calls = []
    const harness = makeHarness(async (url, init) => {
      calls.push({ url, init })
      return new Response(new Uint8Array([0, 128, 255]), { status: 206, headers: { 'content-type': 'application/octet-stream' } })
    })
    try {
      const meta = await harness.open(request({ headers: [['Authorization', 'Bearer local-test']] }))
      assert.equal(meta.status, 206)
      assert.equal(calls[0].init.credentials, 'omit')
      assert.equal(calls[0].init.redirect, 'manual')
      assert.equal(calls[0].init.headers.authorization, 'Bearer local-test')
      assert.equal(calls[0].url, 'https://public.test/data')
      harness.pull(request().id)
      await waitFor(() => harness.events.some((event) => event.type === 'data'))
      const data = harness.events.find((event) => event.type === 'data')
      assert.deepEqual([...new Uint8Array(data.bytes)], [0, 128, 255])
      harness.pull(request().id)
      await waitFor(() => harness.events.some((event) => event.type === 'end'))
      assert.equal(harness.events.filter((event) => event.type === 'data').length, 1)
    } finally { harness.stop() }
  })
  it('skips empty stream chunks without stalling the response', async () => {
    const chunks = [new Uint8Array(0), new TextEncoder().encode('payload'), new Uint8Array(0)]
    const reader = {
      read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true }),
      cancel: async () => {},
    }
    const harness = makeHarness(async () => ({
      status: 200,
      statusText: 'OK',
      headers: new Headers(),
      url: 'https://public.test/data',
      body: { getReader: () => reader },
    }))
    try {
      const meta = await harness.open(request())
      assert.equal(meta.status, 200)
      harness.pull(request().id)
      await waitFor(() => harness.events.some((event) => event.type === 'data'))
      const data = harness.events.find((event) => event.type === 'data')
      assert.equal(new TextDecoder().decode(data.bytes), 'payload')
      harness.pull(request().id)
      await waitFor(() => harness.events.some((event) => event.type === 'end'))
    } finally { harness.stop() }
  })
  it('follows same-origin and credential-free public redirects, but honors error/manual policy', async () => {
    const calls = []
    const responses = [
      new Response(null, { status: 301, headers: { location: 'https://cdn.test/data' } }),
      new Response('asset bytes', { status: 200 }),
    ]
    const harness = makeHarness(async (url, init) => { calls.push({ url, init }); return responses.shift() })
    try {
      const meta = await harness.open(request({ headers: [['Accept', 'text/plain']] }))
      assert.equal(meta.redirected, true)
      assert.equal(meta.url, 'https://cdn.test/data')
      assert.equal(calls.length, 2)
      assert.equal(calls[1].url, 'https://cdn.test/data')
      harness.pull(request().id)
      await waitFor(() => harness.events.some((event) => event.type === 'data'))
      harness.pull(request().id)
      await waitFor(() => harness.events.some((event) => event.type === 'end'))
    } finally { harness.stop() }

    const blocked = makeHarness(async () => new Response(null, { status: 302, headers: { location: 'https://other.test/' } }))
    try {
      await assert.rejects(blocked.open(request({ redirect: 'error' })), /redirect-not-allowed/)
    } finally { blocked.stop() }

    const manual = makeHarness(async () => new Response('redirect body', { status: 302, headers: { location: 'https://other.test/' } }))
    try {
      const meta = await manual.open(request({ redirect: 'manual' }))
      assert.equal(meta.status, 302)
      assert.equal(meta.redirected, false)
      manual.pull(request().id)
      await waitFor(() => manual.events.some((event) => event.type === 'data'))
      manual.pull(request().id)
      await waitFor(() => manual.events.some((event) => event.type === 'end'))
    } finally { manual.stop() }
  })
  it('does not forward authorization in a cross-origin redirect', async () => {
    const harness = makeHarness(async () => new Response(null, { status: 307, headers: { location: 'https://other.test/' } }))
    try {
      await assert.rejects(harness.open(request({ headers: [['Authorization', 'Bearer local-test']] })), /cross-origin-redirect-blocked/)
    } finally { harness.stop() }
  })
  it('cleans up active requests on main-frame navigation and shares one listener set', async () => {
    const harness = makeHarness((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })))
    try {
      const first = harness.open(request())
      const second = harness.open(request({ id: '12345678-1234-1234-1234-123456789abd' }))
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(harness.listenerCount('did-start-navigation'), 1)
      harness.emitSender(
        'did-start-navigation',
        { isMainFrame: true, isSameDocument: false },
        'app://elsewhere/index.html',
        false,
        true
      )
      await assert.rejects(first)
      await assert.rejects(second)
      assert.equal(harness.listenerCount('did-start-navigation'), 0)
      assert.equal(harness.listenerCount('render-process-gone'), 0)
      assert.equal(harness.listenerCount('destroyed'), 0)
    } finally { harness.stop() }
  })
  it('keeps requests alive for same-document navigations', async () => {
    const harness = makeHarness((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })))
    try {
      const opening = harness.open(request())
      await new Promise((resolve) => setImmediate(resolve))
      harness.emitSender(
        'did-start-navigation',
        { isMainFrame: true, isSameDocument: true },
        'app://elsewhere/index.html#section',
        true,
        true
      )
      assert.equal(harness.listenerCount('did-start-navigation'), 1)
      harness.cancel(request().id)
      await assert.rejects(opening)
    } finally { harness.stop() }
  })
  it('preserves typed errors through the ipc invoke envelope', async () => {
    const harness = makeHarness(async () => { throw new TypeError('network down') })
    try {
      const raw = await harness.openRaw(request())
      assert.deepEqual(raw, { ok: false, error: 'network down', name: 'TypeError' })
      await assert.rejects(harness.open(request()), (error) => error.name === 'TypeError' && error.message === 'network down')
    } finally { harness.stop() }
  })
  it('cancels active requests and rejects untrusted frames', async () => {
    const harness = makeHarness((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })))
    try {
      const opening = harness.open(request())
      await new Promise((resolve) => setImmediate(resolve))
      harness.cancel(request().id)
      await assert.rejects(opening)
      const badResult = await harness.openAs(
        { sender: harness.sender, senderFrame: { url: 'https://elsewhere.invalid' } },
        request()
      )
      assert.equal(badResult.ok, false)
      assert.match(badResult.error, /Only the local application/)
    } finally { harness.stop() }
  })
})
