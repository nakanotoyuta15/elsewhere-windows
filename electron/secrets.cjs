'use strict'

const fs = require('node:fs')
const path = require('node:path')

const MAX_SECRET_CHARS = 4 * 1024 * 1024
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160]
const RETRYABLE_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES'])

const waitSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const renameWithRetry = (from, to) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to)
      return
    } catch (error) {
      const retryable = error && RETRYABLE_FS_ERRORS.has(error.code)
      if (!retryable || attempt >= RENAME_RETRY_DELAYS_MS.length) throw error
      waitSync(RENAME_RETRY_DELAYS_MS[attempt])
    }
  }
}

function createSecretStore(file, safeStorage, allowedKeys) {
  let cache
  let lastError = ''
  const load = () => {
    if (cache) return cache
    if (!safeStorage.isEncryptionAvailable()) throw new Error('desktop-secret-encryption-unavailable')
    try {
      const raw = fs.readFileSync(file)
      const plain = safeStorage.decryptString(raw)
      const parsed = JSON.parse(plain)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid credentials file')
      cache = Object.assign(Object.create(null), parsed)
    } catch (error) {
      if (error.code !== 'ENOENT') {
        lastError = 'desktop-secret-read-failed'
        throw new Error(lastError)
      }
      cache = Object.create(null)
    }
    return cache
  }
  const check = (key) => {
    if (typeof key !== 'string' || !allowedKeys.has(key)) throw new Error('desktop-secret-unsupported-key')
  }
  return {
    read(key) {
      check(key)
      const value = load()[key]
      return typeof value === 'string' ? value : null
    },
    write(key, value) {
      check(key)
      if (value !== null && (typeof value !== 'string' || value.length > MAX_SECRET_CHARS)) throw new Error('desktop-secret-too-large')
      const next = Object.assign(Object.create(null), load())
      if (value === null) delete next[key]
      else next[key] = value
      const encrypted = safeStorage.encryptString(JSON.stringify(next))
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.pending`
      let fd
      try {
        fd = fs.openSync(tmp, 'w', 0o600)
        fs.writeFileSync(fd, encrypted)
        fs.fsyncSync(fd)
        fs.closeSync(fd)
        fd = undefined
        renameWithRetry(tmp, file)
        cache = next
        lastError = ''
      } finally {
        if (fd !== undefined) {
          try { fs.closeSync(fd) } catch { /* Preserve the original write failure. */ }
        }
        try { fs.unlinkSync(tmp) } catch { /* It was atomically renamed. */ }
      }
      return true
    },
    status() { return { available: safeStorage.isEncryptionAvailable(), error: lastError, backend: process.platform === 'win32' ? 'Windows DPAPI' : 'OS key store' } },
  }
}
module.exports = { createSecretStore }
