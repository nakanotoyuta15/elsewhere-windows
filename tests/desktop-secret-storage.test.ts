import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'

const secrets = new Map<string, string | null>()
const values = new Map<string, string | null>()
const fakeBridge = {
  readSecret(key: string) { return secrets.has(key) ? secrets.get(key)! : null },
  writeSecret(key: string, value: string | null) { secrets.set(key, value); return true },
}
const local = {
  getItem(key: string) { return values.has(key) ? values.get(key)! : null },
  setItem(key: string, value: string) { values.set(key, value) },
  removeItem(key: string) { values.delete(key) },
}
Object.defineProperty(globalThis, 'window', { configurable: true, value: { ElsewhereDesktop: fakeBridge } })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: local })

const storage = await import('../src/desktop/secretStorage.js')
const originalWriteSecret = fakeBridge.writeSecret

afterEach(() => {
  fakeBridge.writeSecret = originalWriteSecret
})

describe('Windows desktop secret storage adapter', () => {
  it('migrates old plaintext once, then reads encrypted values and clears leftovers', () => {
    local.setItem('legacy-api-key', 'secret-test-value')
    assert.equal(storage.readDesktopSecret('legacy-api-key'), 'secret-test-value')
    assert.equal(local.getItem('legacy-api-key'), null)
    assert.equal(secrets.get('legacy-api-key'), 'secret-test-value')
    assert.equal(storage.readDesktopSecret('legacy-api-key'), 'secret-test-value')
    assert.equal(local.getItem('legacy-api-key'), null)
    local.setItem('legacy-api-key', 'stale-plaintext')
    assert.equal(storage.readDesktopSecret('legacy-api-key'), 'secret-test-value')
    assert.equal(local.getItem('legacy-api-key'), null)
  })
  it('preserves old data if encryption is unavailable and blocks later overwrite', () => {
    local.setItem('failed-migration', 'keep-me')
    fakeBridge.writeSecret = () => { throw new Error('DPAPI unavailable') }
    assert.equal(storage.readDesktopSecret('failed-migration'), null)
    assert.equal(local.getItem('failed-migration'), 'keep-me')
    assert.equal(storage.getSecretError(), 'secret-read-failed')
    assert.equal(storage.writeDesktopSecret('failed-migration', 'replace-me'), false)
    assert.equal(local.getItem('failed-migration'), 'keep-me')
  })
  it('keeps writes retryable after a transient encrypted write failure', () => {
    let failOnce = true
    fakeBridge.writeSecret = (key: string, value: string | null) => {
      if (failOnce) {
        failOnce = false
        return false
      }
      secrets.set(key, value)
      return true
    }
    assert.equal(storage.writeDesktopSecret('retry-key', 'safe-value'), false)
    assert.equal(storage.writeDesktopSecret('retry-key', 'safe-value'), true)
    assert.equal(secrets.get('retry-key'), 'safe-value')
  })
  it('surfaces the newest encrypted storage failure and never writes plaintext', () => {
    fakeBridge.writeSecret = () => { throw new Error('older read failure') }
    local.setItem('older-error-key', 'keep-me')
    assert.equal(storage.readDesktopSecret('older-error-key'), null)
    fakeBridge.writeSecret = () => false
    assert.equal(storage.writeDesktopSecret('api', 'never-plaintext'), false)
    assert.equal(local.getItem('api'), null)
    assert.equal(storage.getSecretError(), 'secret-write-failed')
  })
})
