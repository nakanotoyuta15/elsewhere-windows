'use strict'

const { app, BrowserWindow, ipcMain, protocol, screen, session, safeStorage, shell, dialog, Menu, nativeTheme } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { assertTrustedSender, assetFileUrl, httpUrl, isTrustedPage } = require('./security.cjs')
const { createSecretStore } = require('./secrets.cjs')
const { installNetworkBridge } = require('./network.cjs')
const { normalizeLocale, translate } = require('./i18n.cjs')
const SECRET_KEYS = require('./secret-keys.json')

app.setName('Elsewhere')
// A fixed origin and profile location preserve IndexedDB across reinstall/update and portable launches.
if (process.env.ELSEWHERE_TEST_DATA) app.setPath('userData', path.resolve(process.env.ELSEWHERE_TEST_DATA))
else if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'Elsewhere Windows Dev'))
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])

let win
let stopNetwork
let uiLocale = 'en'
const hasLock = app.requestSingleInstanceLock()
if (!hasLock) app.quit()
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus() } })
  app.whenReady().then(() => {
    uiLocale = normalizeLocale(app.getLocale())
    return start()
  }).catch((error) => {
    dialog.showErrorBox(translate(uiLocale, 'startupFailedTitle'), error instanceof Error ? error.message : String(error))
    app.quit()
  })
}

const csp = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' https: http: wss: ws: blob:",
  "worker-src 'self' blob:",
  "media-src 'self' data: blob: https: http:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

async function start() {
  const root = path.join(__dirname, '..', 'dist')
  if (!fs.existsSync(path.join(root, 'index.html'))) throw new Error(translate(uiLocale, 'missingUiFiles'))
  protocol.handle('app', async (request) => {
    try {
      const fileUrl = assetFileUrl(request.url, root)
      const file = fileURLToPath(fileUrl)
      const extension = path.extname(file).toLowerCase()
      const contentType = ({
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.woff': 'font/woff',
        '.woff2': 'font/woff2',
        '.ttf': 'font/ttf',
        '.wasm': 'application/wasm',
        '.json': 'application/json; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8',
      })[extension] || 'application/octet-stream'
      const headers = new Headers({
        'Content-Type': contentType,
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
      })
      return new Response(fs.readFileSync(file), { status: 200, headers })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  const store = createSecretStore(path.join(app.getPath('userData'), 'credentials.dpapi'), safeStorage, new Set(SECRET_KEYS))
  const handleSync = (channel, handler) => ipcMain.on(channel, (event, ...args) => {
    try {
      assertTrustedSender(event)
      event.returnValue = { ok: true, value: handler(...args) }
    } catch (error) {
      event.returnValue = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  handleSync('desktop:secret-read', (key) => store.read(key))
  handleSync('desktop:secret-write', (key, value) => store.write(key, value))
  handleSync('desktop:secret-status', () => store.status())
  const handleInvoke = (channel, handler) => ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { ok: true, value: await handler(event, ...args) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : 'Error' }
    }
  })
  handleInvoke('desktop:open-external', async (event, raw) => {
    assertTrustedSender(event)
    await shell.openExternal(httpUrl(raw).href)
  })
  handleInvoke('desktop:open-data-folder', async (event) => {
    assertTrustedSender(event)
    const error = await shell.openPath(app.getPath('userData'))
    if (error) throw new Error(error)
  })
  ipcMain.on('desktop:locale', (event, locale) => {
    try {
      assertTrustedSender(event)
      if (typeof locale !== 'string') return
      const nextLocale = normalizeLocale(locale)
      if (nextLocale === uiLocale) return
      uiLocale = nextLocale
      Menu.setApplicationMenu(buildMenu())
    } catch { /* Ignore untrusted messages. */ }
  })
  ipcMain.on('desktop:theme', (event, theme) => {
    try {
      assertTrustedSender(event)
      if (!['light', 'dark', 'system'].includes(theme)) return
      nativeTheme.themeSource = theme
      setOverlay()
    } catch { /* Ignore untrusted messages. */ }
  })
  ipcMain.on('desktop:window', (event, action) => {
    try {
      assertTrustedSender(event)
      if (!win || event.sender !== win.webContents) return
      if (action === 'minimize') win.minimize()
      else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize()
      else if (action === 'close') win.close()
    } catch { /* Ignore untrusted messages. */ }
  })
  stopNetwork = installNetworkBridge(ipcMain, session.defaultSession)
  let mediaPermission = 'ask'
  let mediaAlwaysAllowed = false
  let pendingMediaPrompt = null
  const mediaPermissionFile = path.join(app.getPath('userData'), 'permissions.json')
  try {
    const saved = JSON.parse(fs.readFileSync(mediaPermissionFile, 'utf8'))
    mediaAlwaysAllowed = saved?.media === true
  } catch {
    // No saved decision yet.
  }
  const saveMediaPermission = () => {
    try {
      fs.mkdirSync(path.dirname(mediaPermissionFile), { recursive: true })
      fs.writeFileSync(mediaPermissionFile, JSON.stringify({ media: mediaAlwaysAllowed }))
    } catch {
      // A failed save only means the choice applies to this session.
    }
  }
  const mediaGranted = () => mediaAlwaysAllowed || mediaPermission === 'granted'
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    if (!isTrustedPage(requestingOrigin)) return false
    if (permission === 'clipboard-sanitized-write') return true
    if (permission !== 'media') return false
    if (details?.mediaType && details.mediaType !== 'audio') return false
    return mediaGranted()
  })
  session.defaultSession.setPermissionRequestHandler(async (contents, permission, callback, details) => {
    if (!win || win.isDestroyed() || contents !== win.webContents || !isTrustedPage(details.requestingUrl || contents.getURL())) return callback(false)
    if (permission === 'clipboard-sanitized-write') return callback(true)
    if (permission !== 'media' || !details.mediaTypes?.length || details.mediaTypes.some((kind) => kind !== 'audio')) return callback(false)
    if (mediaGranted()) return callback(true)
    if (mediaPermission === 'denied') return callback(false)
    if (!pendingMediaPrompt) {
      pendingMediaPrompt = dialog.showMessageBox(win, { type: 'question', title: translate(uiLocale, 'micTitle'), message: translate(uiLocale, 'micMessage'), detail: translate(uiLocale, 'micDetail'), buttons: [translate(uiLocale, 'micAllowSession'), translate(uiLocale, 'micAllowAlways'), translate(uiLocale, 'micDeny')], defaultId: 0, cancelId: 2 })
        .finally(() => { pendingMediaPrompt = null })
    }
    const result = await pendingMediaPrompt
    if (!win || win.isDestroyed()) return callback(false)
    if (result.response === 0) {
      mediaPermission = 'granted'
    } else if (result.response === 1) {
      mediaAlwaysAllowed = true
      mediaPermission = 'granted'
      saveMediaPermission()
    } else {
      mediaPermission = 'denied'
    }
    callback(result.response !== 2)
  })
  makeWindow()
  nativeTheme.on('updated', setOverlay)
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) makeWindow() })
}

const WINDOW_STATE_FILE = 'window-state.json'
const readSavedWindowState = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), WINDOW_STATE_FILE), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}
const getInitialWindowState = () => {
  const saved = readSavedWindowState()
  const savedBounds =
    Number.isFinite(saved?.x) &&
    Number.isFinite(saved?.y) &&
    Number.isFinite(saved?.width) &&
    saved.width > 0 &&
    Number.isFinite(saved?.height) &&
    saved.height > 0
      ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
      : null
  const workArea = savedBounds
    ? screen.getDisplayMatching(savedBounds).workArea
    : screen.getPrimaryDisplay().workArea
  const minWidth = Math.min(900, workArea.width)
  const minHeight = Math.min(620, workArea.height)
  const width = Math.max(minWidth, Math.min(savedBounds?.width ?? 1280, workArea.width))
  const height = Math.max(minHeight, Math.min(savedBounds?.height ?? 860, workArea.height))
  const x = savedBounds
    ? Math.min(Math.max(savedBounds.x, workArea.x), workArea.x + workArea.width - width)
    : undefined
  const y = savedBounds
    ? Math.min(Math.max(savedBounds.y, workArea.y), workArea.y + workArea.height - height)
    : undefined
  return { width, height, minWidth, minHeight, ...(x === undefined ? {} : { x, y }), isMaximized: saved?.isMaximized === true }
}
const saveWindowState = (window) => {
  if (!window || window.isDestroyed()) return
  try {
    const bounds = window.getNormalBounds()
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    fs.writeFileSync(
      path.join(app.getPath('userData'), WINDOW_STATE_FILE),
      JSON.stringify({ ...bounds, isMaximized: window.isMaximized() })
    )
  } catch {
    // Window geometry is best-effort.
  }
}

function setOverlay() {
  if (!win || win.isDestroyed()) return
  const dark = nativeTheme.shouldUseDarkColors
  win.setTitleBarOverlay({ color: dark ? '#141414' : '#ffffff', symbolColor: dark ? '#eeeeef' : '#252528', height: 38 })
  win.setBackgroundColor(dark ? '#141414' : '#ffffff')
}
function action(value) { if (win && !win.isDestroyed()) win.webContents.send('desktop:action', value) }
function makeWindow() {
  const { isMaximized, ...windowState } = getInitialWindowState()
  win = new BrowserWindow({
    ...windowState,
    title: 'Elsewhere', icon: path.join(__dirname, 'elsewhere.ico'), show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#141414' : '#ffffff',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#141414', symbolColor: '#eeeeef', height: 38 },
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, spellcheck: false },
  })
  setOverlay()
  win.setMenuBarVisibility(false)
  win.webContents.setWindowOpenHandler(({ url }) => {
    try { void shell.openExternal(httpUrl(url).href) } catch { /* No privileged external schemes. */ }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    try { void shell.openExternal(httpUrl(url).href) } catch { /* App navigation stays local. */ }
  })
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  const notifyFullscreen = (fullscreen) => {
    if (win && !win.isDestroyed()) win.webContents.send('desktop:fullscreen', fullscreen)
  }
  // isFullScreen() is not guaranteed to reflect the final state while these events run,
  // so the event itself is the source of truth.
  win.on('enter-full-screen', () => notifyFullscreen(true))
  win.on('leave-full-screen', () => notifyFullscreen(false))
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (((input.control || input.meta) && input.code === 'KeyR') || input.code === 'F5') {
      event.preventDefault()
    }
  })
  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return
    if (isMaximized) win.maximize()
    win.show()
  })
  let windowStateTimer
  const scheduleWindowStateSave = () => {
    clearTimeout(windowStateTimer)
    windowStateTimer = setTimeout(() => saveWindowState(win), 300)
  }
  win.on('resize', scheduleWindowStateSave)
  win.on('move', scheduleWindowStateSave)
  win.on('close', () => {
    clearTimeout(windowStateTimer)
    saveWindowState(win)
  })
  win.on('closed', () => { win = undefined })
  Menu.setApplicationMenu(buildMenu())
  void win.loadURL('app://elsewhere/index.html').catch((error) => {
    if (!win || win.isDestroyed()) return
    dialog.showErrorBox(translate(uiLocale, 'loadFailedTitle'), error instanceof Error ? error.message : String(error))
    win.close()
  })
}
function buildMenu() {
  const template = [{ label: translate(uiLocale, 'menuApplication'), submenu: [
    { label: translate(uiLocale, 'menuNewChat'), click: () => action('new-chat') },
    { label: translate(uiLocale, 'menuSettings'), click: () => action('settings') },
    { label: translate(uiLocale, 'menuSearchChats'), click: () => action('search') },
    { label: translate(uiLocale, 'menuSync'), click: () => action('sync') },
    { type: 'separator' }, { role: 'quit', label: translate(uiLocale, 'menuQuit') },
  ] }, { label: translate(uiLocale, 'menuEdit'), submenu: [
    { role: 'undo', label: translate(uiLocale, 'menuUndo') },
    { role: 'redo', label: translate(uiLocale, 'menuRedo') },
    { type: 'separator' },
    { role: 'cut', label: translate(uiLocale, 'menuCut') },
    { role: 'copy', label: translate(uiLocale, 'menuCopy') },
    { role: 'paste', label: translate(uiLocale, 'menuPaste') },
    { role: 'selectAll', label: translate(uiLocale, 'menuSelectAll') },
  ] }, { label: translate(uiLocale, 'menuView'), submenu: [
    { role: 'resetZoom', label: translate(uiLocale, 'menuResetZoom') },
    { role: 'zoomIn', label: translate(uiLocale, 'menuZoomIn') },
    { role: 'zoomOut', label: translate(uiLocale, 'menuZoomOut') },
    { role: 'togglefullscreen', label: translate(uiLocale, 'menuToggleFullscreen') },
  ] }]
  return Menu.buildFromTemplate(template)
}
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => stopNetwork?.())
