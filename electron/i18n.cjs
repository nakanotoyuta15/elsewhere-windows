'use strict'

const ZH_HANS = {
  menuApplication: '应用',
  menuNewChat: '新建对话',
  menuSettings: '设置',
  menuSearchChats: '搜索聊天',
  menuSync: '同步',
  menuQuit: '退出',
  menuEdit: '编辑',
  menuUndo: '撤销',
  menuRedo: '重做',
  menuCut: '剪切',
  menuCopy: '复制',
  menuPaste: '粘贴',
  menuSelectAll: '全选',
  menuView: '显示',
  menuResetZoom: '重置缩放',
  menuZoomIn: '放大',
  menuZoomOut: '缩小',
  menuToggleFullscreen: '切换全屏',
  startupFailedTitle: 'Elsewhere 无法启动',
  loadFailedTitle: 'Elsewhere 无法加载界面',
  missingUiFiles: '缺少界面文件，请先构建项目或重新安装完整应用。',
  micTitle: '允许使用麦克风？',
  micMessage: '语音输入需要使用麦克风。',
  micDetail: '只有你启动语音输入时才录音。若配置了在线语音识别，录音会发送给你选择的服务。',
  micAllowSession: '允许本次会话',
  micAllowAlways: '始终允许',
  micDeny: '不允许',
}

const ZH_HANT = {
  menuApplication: '應用',
  menuNewChat: '新增對話',
  menuSettings: '設定',
  menuSearchChats: '搜尋聊天',
  menuSync: '同步',
  menuQuit: '結束',
  menuEdit: '編輯',
  menuUndo: '復原',
  menuRedo: '重做',
  menuCut: '剪下',
  menuCopy: '複製',
  menuPaste: '貼上',
  menuSelectAll: '全選',
  menuView: '檢視',
  menuResetZoom: '重設縮放',
  menuZoomIn: '放大',
  menuZoomOut: '縮小',
  menuToggleFullscreen: '切換全螢幕',
  startupFailedTitle: 'Elsewhere 無法啟動',
  loadFailedTitle: 'Elsewhere 無法載入介面',
  missingUiFiles: '缺少介面檔案，請先建置專案或重新安裝完整應用程式。',
  micTitle: '允許使用麥克風？',
  micMessage: '語音輸入需要使用麥克風。',
  micDetail: '只有你啟動語音輸入時才錄音。若設定了線上語音辨識，錄音會傳送給你選擇的服務。',
  micAllowSession: '允許本次會話',
  micAllowAlways: '始終允許',
  micDeny: '不允許',
}

const EN = {
  menuApplication: 'Application',
  menuNewChat: 'New chat',
  menuSettings: 'Settings',
  menuSearchChats: 'Search chats',
  menuSync: 'Sync',
  menuQuit: 'Quit',
  menuEdit: 'Edit',
  menuUndo: 'Undo',
  menuRedo: 'Redo',
  menuCut: 'Cut',
  menuCopy: 'Copy',
  menuPaste: 'Paste',
  menuSelectAll: 'Select all',
  menuView: 'View',
  menuResetZoom: 'Actual size',
  menuZoomIn: 'Zoom in',
  menuZoomOut: 'Zoom out',
  menuToggleFullscreen: 'Toggle full screen',
  startupFailedTitle: 'Elsewhere failed to start',
  loadFailedTitle: 'Elsewhere failed to load its interface',
  missingUiFiles: 'The interface files are missing. Build the project or reinstall the complete app.',
  micTitle: 'Allow microphone access?',
  micMessage: 'Voice input needs the microphone.',
  micDetail: 'Audio is recorded only while you start voice input. If online speech recognition is configured, the recording is sent to the service you chose.',
  micAllowSession: 'Allow for this session',
  micAllowAlways: 'Always allow',
  micDeny: 'Don\'t allow',
}

const normalizeLocale = (locale) => {
  if (typeof locale !== 'string' || !locale) return 'en'
  const value = locale.toLowerCase()
  if (!value.startsWith('zh')) return 'en'
  if (value.includes('hans')) return 'zh-CN'
  if (value.includes('hant') || value.includes('tw')) return 'zh-Hant'
  if (value.includes('hk') || value.includes('mo')) return 'zh-HK'
  return 'zh-CN'
}

const translate = (locale, key) => {
  const normalized = normalizeLocale(locale)
  if (normalized === 'zh-CN') return ZH_HANS[key] ?? EN[key] ?? key
  if (normalized === 'zh-Hant' || normalized === 'zh-HK') return ZH_HANT[key] ?? EN[key] ?? key
  return EN[key] ?? key
}

module.exports = { normalizeLocale, translate }
