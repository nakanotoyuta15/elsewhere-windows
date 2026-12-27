import { create } from 'zustand'
import { emitSyncLocalChange, touchSettingsDomain, withSyncSuppressed } from './sync/events.js'

const SHOW_USAGE_IN_CHAT_KEY = 'elsewhere:show-usage-in-chat'
const TITLE_MODEL_KEY = 'elsewhere:title-model'
const BACKGROUND_KEEP_ALIVE_KEY = 'elsewhere:background-keep-alive'
const BACKGROUND_NOTIFY_KEY = 'elsewhere:background-notify'
const NOTIFICATION_PERMISSION_ASKED_KEY = 'elsewhere:notification-permission-asked'
const SLICE_LONG_IMAGE_KEY = 'elsewhere:slice-long-image'
const CUSTOM_PDF_MODE_KEY = 'elsewhere:custom-pdf-mode'

const readBoolPref = (key: string, defaultValue: boolean): boolean => {
  try {
    const raw = localStorage.getItem(key)
    if (raw === 'true') {
      return true
    }
    if (raw === 'false') {
      return false
    }
    return defaultValue
  } catch {
    return defaultValue
  }
}

const writeBoolPref = (key: string, value: boolean): boolean => {
  try {
    localStorage.setItem(key, String(value))
    return true
  } catch {
    return false
  }
}

const initialTitleModel = (): string => {
  try {
    return localStorage.getItem(TITLE_MODEL_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

type ElsewherePrefsState = {
  showUsageInChat: boolean
  titleModel: string
  backgroundKeepAlive: boolean
  backgroundNotify: boolean
  notificationPermissionAsked: boolean
  sliceLongImage: boolean
  customPdfMode: 'auto' | 'local'
}

export const useElsewherePrefs = create<ElsewherePrefsState>(() => ({
  showUsageInChat: readBoolPref(SHOW_USAGE_IN_CHAT_KEY, true),
  titleModel: initialTitleModel(),
  backgroundKeepAlive: readBoolPref(BACKGROUND_KEEP_ALIVE_KEY, true),
  backgroundNotify: readBoolPref(BACKGROUND_NOTIFY_KEY, true),
  notificationPermissionAsked: readBoolPref(NOTIFICATION_PERMISSION_ASKED_KEY, false),
  sliceLongImage: readBoolPref(SLICE_LONG_IMAGE_KEY, true),
  customPdfMode: (() => {
    try {
      return localStorage.getItem(CUSTOM_PDF_MODE_KEY) === 'local' ? 'local' : 'auto'
    } catch {
      return 'auto'
    }
  })(),
}))

export const setShowUsageInChat = (showUsageInChat: boolean): boolean => {
  const saved = writeBoolPref(SHOW_USAGE_IN_CHAT_KEY, showUsageInChat)
  useElsewherePrefs.setState({ showUsageInChat })
  touchSettingsDomain('prefs')
  emitSyncLocalChange('settings')
  return saved
}

export const setTitleModel = (model: string): boolean => {
  const titleModel = model.trim()
  let saved = true
  try {
    if (titleModel) {
      localStorage.setItem(TITLE_MODEL_KEY, titleModel)
    } else {
      localStorage.removeItem(TITLE_MODEL_KEY)
    }
  } catch {
    saved = false
  }
  useElsewherePrefs.setState({ titleModel })
  touchSettingsDomain('prefs')
  emitSyncLocalChange('settings')
  return saved
}

export const setBackgroundKeepAlive = (backgroundKeepAlive: boolean): boolean => {
  const saved = writeBoolPref(BACKGROUND_KEEP_ALIVE_KEY, backgroundKeepAlive)
  useElsewherePrefs.setState({ backgroundKeepAlive })
  return saved
}

export const setBackgroundNotify = (backgroundNotify: boolean): boolean => {
  const saved = writeBoolPref(BACKGROUND_NOTIFY_KEY, backgroundNotify)
  useElsewherePrefs.setState({ backgroundNotify })
  return saved
}

export const setNotificationPermissionAsked = (notificationPermissionAsked: boolean): boolean => {
  const saved = writeBoolPref(NOTIFICATION_PERMISSION_ASKED_KEY, notificationPermissionAsked)
  useElsewherePrefs.setState({ notificationPermissionAsked })
  return saved
}

export const setSliceLongImage = (sliceLongImage: boolean): boolean => {
  const saved = writeBoolPref(SLICE_LONG_IMAGE_KEY, sliceLongImage)
  useElsewherePrefs.setState({ sliceLongImage })
  touchSettingsDomain('prefs')
  emitSyncLocalChange('settings')
  return saved
}

export const setCustomPdfMode = (customPdfMode: 'auto' | 'local'): boolean => {
  let saved = true
  try {
    localStorage.setItem(CUSTOM_PDF_MODE_KEY, customPdfMode)
  } catch {
    saved = false
  }
  useElsewherePrefs.setState({ customPdfMode })
  touchSettingsDomain('prefs')
  emitSyncLocalChange('settings')
  return saved
}

export const hydrateSyncedPrefs = (patch: {
  showUsageInChat?: boolean
  titleModel?: string
  sliceLongImage?: boolean
  customPdfMode?: 'auto' | 'local'
}): boolean =>
  withSyncSuppressed(() => {
    let saved = true
    if (patch.showUsageInChat !== undefined && !setShowUsageInChat(patch.showUsageInChat)) {
      saved = false
    }
    if (patch.titleModel !== undefined && !setTitleModel(patch.titleModel)) {
      saved = false
    }
    if (patch.sliceLongImage !== undefined && !setSliceLongImage(patch.sliceLongImage)) {
      saved = false
    }
    if (patch.customPdfMode !== undefined && !setCustomPdfMode(patch.customPdfMode)) {
      saved = false
    }
    return saved
  })
