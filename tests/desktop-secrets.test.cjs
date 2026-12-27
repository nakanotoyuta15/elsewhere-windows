'use strict'
const { describe, it, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createSecretStore } = require('../electron/secrets.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'elsewhere-vault-unit-'))
const keys = new Set(['api-key', 'sync-secrets'])
const fakeEncryption = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from('encrypted:' + Buffer.from(text).toString('base64')),
  decryptString: (bytes) => {
    const raw = bytes.toString()
    if (!raw.startsWith('encrypted:')) throw new Error('Corrupt encrypted file')
    return Buffer.from(raw.slice(10), 'base64').toString('utf8')
  },
}

describe('desktop encrypted vault persistence (with an injected OS encryption stub)', () => {
  after(() => fs.rmSync(root, { recursive: true, force: true }))
  it('writes, reloads, updates and removes allowed secrets atomically', () => {
    fs.mkdirSync(root, { recursive: true })
    const file = path.join(root, `vault-${process.pid}.bin`)
    try {
      const store = createSecretStore(file, fakeEncryption, keys)
      assert.equal(store.read('api-key'), null)
      assert.equal(store.write('api-key', 'local-test-only'), true)
      assert.equal(fs.readFileSync(file).includes(Buffer.from('local-test-only')), false)
      const second = createSecretStore(file, fakeEncryption, keys)
      assert.equal(second.read('api-key'), 'local-test-only')
      second.write('sync-secrets', '{"password":"test"}')
      second.write('api-key', null)
      const third = createSecretStore(file, fakeEncryption, keys)
      assert.equal(third.read('api-key'), null)
      assert.equal(third.read('sync-secrets'), '{"password":"test"}')
      assert.equal(fs.existsSync(file + '.pending'), false)
    } finally { fs.rmSync(file, { force: true }) }
  })
  it('refuses unexpected storage keys and never falls back to plaintext when OS encryption fails', () => {
    const file = path.join(root, `unavailable-${process.pid}.bin`)
    const store = createSecretStore(file, { ...fakeEncryption, isEncryptionAvailable: () => false }, keys)
    assert.throws(() => store.read('__proto__'))
    assert.throws(() => store.write('api-key', 'must-not-be-written'))
    assert.equal(fs.existsSync(file), false)
  })
  it('retries transient rename failures while writing the vault', () => {
    fs.mkdirSync(root, { recursive: true })
    const file = path.join(root, `retry-${process.pid}.bin`)
    const originalRename = fs.renameSync
    let attempts = 0
    fs.renameSync = (from, to) => {
      attempts += 1
      if (attempts <= 2) {
        const error = new Error('file is locked')
        error.code = 'EPERM'
        throw error
      }
      return originalRename(from, to)
    }
    try {
      const store = createSecretStore(file, fakeEncryption, keys)
      assert.equal(store.write('api-key', 'retry-value'), true)
      assert.equal(attempts, 3)
      assert.equal(createSecretStore(file, fakeEncryption, keys).read('api-key'), 'retry-value')
    } finally {
      fs.renameSync = originalRename
      fs.rmSync(file, { force: true })
    }
  })
  it('does not overwrite an unreadable credentials file', () => {
    fs.mkdirSync(root, { recursive: true })
    const file = path.join(root, `broken-${process.pid}.bin`)
    fs.writeFileSync(file, 'broken')
    try {
      const store = createSecretStore(file, fakeEncryption, keys)
      assert.throws(() => store.write('api-key', 'new'))
      assert.equal(fs.readFileSync(file, 'utf8'), 'broken')
      assert.ok(store.status().error)
    } finally { fs.rmSync(file, { force: true }) }
  })
})
