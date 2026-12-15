import { desktop } from './bridge.js'

const errors = new Map<string, { message: string; sequence: number }>()
let errorSequence = 0
// Only a failed encrypted read blocks later writes; a failed write must stay retryable.
const readFailedKeys = new Set<string>()
const listeners = new Set<() => void>()
const publish = (key: string, message?: string) => {
  if (message) {
    errors.set(key, { message, sequence: ++errorSequence })
  } else {
    errors.delete(key)
  }
  for (const listener of listeners) {
    listener()
  }
}
export const subscribeSecretErrors = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const getSecretError = () => {
  let latest: { message: string; sequence: number } | null = null
  for (const entry of errors.values()) {
    if (!latest || entry.sequence > latest.sequence) {
      latest = entry
    }
  }
  return latest?.message ?? ''
}

/** Explicit storage adapter. Existing plaintext is removed only after encryption succeeds. */
export const readDesktopSecret = (key: string): string | null => {
  if (!desktop) {
    return null
  }
  try {
    const saved = desktop.readSecret(key)
    if (saved !== null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(key)
        } catch {
          // A leftover plaintext copy is best-effort cleanup.
        }
      }
      readFailedKeys.delete(key)
      publish(key)
      return saved
    }
    const legacy = typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
    if (legacy === null) {
      readFailedKeys.delete(key)
      publish(key)
      return null
    }
    if (!desktop.writeSecret(key, legacy)) {
      throw new Error('secret-migration-failed')
    }
    localStorage.removeItem(key)
    readFailedKeys.delete(key)
    publish(key)
    return legacy
  } catch (error) {
    readFailedKeys.add(key)
    const code = error instanceof Error ? error.message : ''
    publish(key, code.startsWith('desktop-secret-') || code.startsWith('secret-') ? code : 'secret-read-failed')
    return null
  }
}

export const writeDesktopSecret = (key: string, value: string | null): boolean => {
  if (!desktop) {
    return false
  }
  try {
    // A failed encrypted read must not turn into a destructive write of an empty snapshot.
    if (readFailedKeys.has(key)) {
      throw new Error('secret-write-blocked')
    }
    if (!desktop.writeSecret(key, value)) {
      throw new Error('secret-write-failed')
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key)
    }
    publish(key)
    return true
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    publish(key, code.startsWith('desktop-secret-') || code.startsWith('secret-') ? code : 'secret-write-failed')
    return false
  }
}
