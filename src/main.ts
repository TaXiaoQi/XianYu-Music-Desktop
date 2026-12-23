import { startCoreQualityWarm } from './services/domain/qualityLadder';
import { warmCoreFailurePolicy } from './services/domain/pluginFailurePolicy';
import { createApp } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { installCriticalFirstPaintSync } from './composables/criticalFirstPaint'
import { getCurrentWindow } from '@tauri-apps/api/window'
import './style.css'
import './utils/requestIdleCallbackPolyfill'
import App from './App.vue'
import router from './router'
import { applyPersistedStartupTheme, applyPersistedThemeColor, shouldApplyStartupThemePaint } from './composables/startupTheme'
import { createDynamicImportRecovery } from './utils/dynamicImportRecovery'
import { installApplicationLogger } from './services/applicationLogger'
import { initFallbackModuleSync } from './services/fallbackModules/sync'
import { reportError } from './services/domain/usageStats'
import { installScrollbarController } from './utils/scrollbarController'
import { setLoggerCallback } from './services/domain/pluginEngineBase'
import { notificationApi } from './services/tauri/notificationApi'
import { registerAuthPromptPort } from './services/domain/authPromptPort'
import { registerLyricsPlayerPreloader } from './services/domain/lyricsPlayerPreloader'
import { preloadAmlLyricPlayer } from './components/player/amlLyricPlayerLoader'
import { showBanDialog, showSessionExpiredDialog } from './composables/useBanDialog'
import { toEnglishWhenEnglish } from './i18n'


const currentWindowLabel = (() => {
  try {
    return getCurrentWindow().label
  } catch {
    return 'main'
  }
})()

installApplicationLogger(currentWindowLabel)

// 插件引擎域内 log() 此前无回调注册、消息全被静默丢弃（getLyric/MV 探测等
// 排障日志在 devtools 与日志文件里都不可见）——统一转发到 console
setLoggerCallback((msg) => console.log('[plugin-engine]', msg))

if (currentWindowLabel === 'main') {
  initFallbackModuleSync()
}

applyPersistedThemeColor()

if (shouldApplyStartupThemePaint(currentWindowLabel)) {
  applyPersistedStartupTheme()
}

const formatError = (error: unknown) => {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}${error.stack ? `\n\n${error.stack}` : ''}`
  }

  if (typeof error === 'string') {
    return error
  }

  try {
    return JSON.stringify(error, null, 2)
  } catch {
    return String(error)
  }
}

const DYNAMIC_IMPORT_RELOAD_KEY = 'xianyu_dynamic_import_reload'

const recoverDynamicImportError = createDynamicImportRecovery({
  getLastReloadAt: () => {
    try {
      return Number(sessionStorage.getItem(DYNAMIC_IMPORT_RELOAD_KEY) ?? 0)
    } catch {
      return 0
    }
  },
  setLastReloadAt: (value) => {
    try {
      sessionStorage.setItem(DYNAMIC_IMPORT_RELOAD_KEY, String(value))
    } catch {
      // 当前运行周期状态仍可阻止同一错误从多个通道重复处理。
    }
  },
  reload: () => window.location.reload(),
  schedule: (callback, delay) => {
    console.warn('动态模块加载失败，正在刷新应用以恢复。')
    window.setTimeout(callback, delay)
  },
})

const showFatalError = (title: string, error: unknown) => {
  const message = formatError(error)
  console.error(title, error)

  let diagnosticDump = ''
  try {
    const lbTrace = (window as Window & { __lbTrace?: unknown }).__lbTrace
    if (Array.isArray(lbTrace) && lbTrace.length > 0) {
      diagnosticDump = `\n\nleaderboard trace:\n${lbTrace.join('\n')}`
    }
  } catch {
    // 诊断信息获取失败不影响错误展示
  }

  try {
    localStorage.setItem('xianyu_last_fatal_error', `${title}\n\n${message}${diagnosticDump}`)
  } catch {
    // Ignore storage failures. The visible fallback is the important part. 
  }

  const appRoot = document.getElementById('app')
  if (!appRoot) return

  appRoot.replaceChildren()

  const page = document.createElement('div')
  page.className = 'fatal-error-page'

  const card = document.createElement('div')
  card.className = 'fatal-error-card'

  const titleEl = document.createElement('div')
  titleEl.className = 'fatal-error-title'
  titleEl.textContent = title

  const hint = document.createElement('div')
  hint.className = 'fatal-error-hint'
  hint.textContent = '应用启动时发生异常。请把下面的错误信息反馈给开发者。'

  const detail = document.createElement('pre')
  detail.className = 'fatal-error-detail'
  detail.textContent = `${message}${diagnosticDump}`

  card.append(titleEl, hint, detail)
  page.append(card)
  appRoot.append(page)
}

const app = createApp(App)
const pinia = createPinia()
setActivePinia(pinia)

// 应用装配层：把 i18n 文案本地化注入到 tauri 通知服务
notificationApi.setNotificationTextTransform(toEnglishWhenEnglish)
// 应用装配层：鉴权弹窗端口注入（状态层不依赖 composables 层对话框）
registerAuthPromptPort({ showBanDialog, showSessionExpiredDialog })
// 应用装配层：歌词播放器预加载端口注入（feature 层不直接 import 组件层）
registerLyricsPlayerPreloader(preloadAmlLyricPlayer)

installCriticalFirstPaintSync(router)

// 预热 Core 音质判定缓存（normalize/legacy 表，fire-and-forget；
// 宿主不可用时自动降级 TS 表，不阻塞启动）。
startCoreQualityWarm()
void warmCoreFailurePolicy()

interface ComponentChainNode {
  $?: ComponentChainNode
  type?: { __name?: string; name?: string } | null
  parent?: ComponentChainNode | null
}

const formatComponentChain = (instance: unknown): string => {
  const names: string[] = []
  let current = instance as ComponentChainNode | null | undefined
  if (current && current.$) current = current.$
  while (current) {
    const type = current.type
    const name = type ? (type.__name || type.name) : undefined
    if (name) names.push(`<${name}>`)
    current = current.parent
  }
  return names.length > 0 ? `\n\ncomponent chain:\n${names.join(' at ')}` : ''
}

app.use(pinia)
app.use(router)

// 上报前脱敏本机用户名路径（stack / message 中可能包含 C:\Users\<name> 等）
const sanitizeForReport = (value: string): string =>
  value
    .replace(/([A-Za-z]:\\+Users\\+)[^\\\s"'`]+/gi, '$1<user>')
    .replace(/\/home\/[^/\s"'`]+/g, '/home/<user>')
    .replace(/\/Users\/[^/\s"'`]+/g, '/Users/<user>')

const reportSanitizedError = (
  type: string,
  message: string,
  stack = '',
  info = '',
) => {
  reportError(type, sanitizeForReport(message), sanitizeForReport(stack), info)
}

// 运行时错误（组件 / 全局脚本 / 未处理异步拒绝）只记录与上报，不再清空 #app：
// 单次偶发异步失败不应让整个应用进入不可操作的致命错误页。
// 致命错误页仅保留给启动阶段（挂载失败、初始路由解析失败）。
app.config.errorHandler = (error, _instance, info) => {
  const chain = _instance ? formatComponentChain(_instance) : ''
  console.error(`[VueError ${info}] component chain: ${chain || '(no instance)'}`, error)
  if (recoverDynamicImportError(error)) return
  if (isBenignTauriChannelError(error)) return
  if (error instanceof Error) {
    reportSanitizedError(error.name || 'VueError', error.message, error.stack, info)
  } else {
    reportSanitizedError('VueError', String(error), '', info)
  }
}

document.addEventListener('contextmenu', (e) => e.preventDefault())

installScrollbarController()

const isBenignResizeObserverError = (error: unknown): boolean => {
  const msg = typeof error === 'string'
    ? error
    : (error instanceof Error ? error.message : String(error ?? ''))
  return msg.includes('ResizeObserver loop completed with undelivered notifications')
    || msg.includes('ResizeObserver loop limit exceeded')
}

const isBenignTauriChannelError = (error: unknown): boolean => {
  const msg = typeof error === 'string'
    ? error
    : (error instanceof Error ? error.message : String(error ?? ''))
  return msg.includes('sending on a closed channel')
    || msg.includes('channel closed')
    || msg.includes('Failed to send message to channel')
}

window.addEventListener('error', (event) => {
  const error = event.error ?? event.message
  if (isBenignResizeObserverError(error) || isBenignTauriChannelError(error)) {
    event.preventDefault()
    return
  }
  const locationInfo = sanitizeForReport(`${event.filename}:${event.lineno}:${event.colno}`)
  if (error instanceof Error) {
    reportSanitizedError(error.name || 'Error', error.message, error.stack, locationInfo)
  } else if (typeof error === 'string') {
    reportSanitizedError('WindowError', error, '', locationInfo)
  }
  console.error('[WindowError]', error)
  if (recoverDynamicImportError(error)) {
    event.preventDefault()
  }
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  if (recoverDynamicImportError(reason) || isBenignTauriChannelError(reason)) {
    event.preventDefault()
    return
  }
  if (reason instanceof Error) {
    reportSanitizedError('unhandledrejection', reason.message, reason.stack)
  } else {
    reportSanitizedError('unhandledrejection', String(reason))
  }
  console.error('[UnhandledRejection]', reason)
})

const mountApp = () => {
  try {
    app.mount('#app')
  } catch (error) {
    showFatalError('应用挂载失败', error)
  }
}

router.isReady().then(mountApp, (error) => {
  showFatalError('初始路由解析失败', error)
  mountApp()
})
