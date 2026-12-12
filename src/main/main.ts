import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  ipcMain,
  shell,
  Notification,
  screen
} from 'electron'
import { join } from 'path'
import { tmpdir } from 'os'
import { appendFileSync, mkdirSync, statSync, renameSync, writeFileSync } from 'fs'
import { createServer as createHttpServer, IncomingMessage, ServerResponse } from 'http'
import { is } from '@electron-toolkit/utils'
import { autoUpdater } from 'electron-updater'
import { loadSettings, peekHoverControl, saveSettings, Settings, ViewMode, UltraPosition } from './settings'
import { UsageData, ProfileData, UsageEntry, BetaProvidersData } from './claudeApi'
import { WEEKLY_FIELD_DEFS } from './fieldDefs'
import { saveUsageHistory, getUsageHistory, debugSeedHistory, debugClearHistory, saveCodexUsageHistory, getCodexPaceHistory } from './db'
import { getTokenFromCredentials } from './credentials'
import { ClaudeWebFetcher } from './claudeWebFetcher'
import { GitHubCopilotFetcher } from './githubCopilotFetcher'
import { CodexFetcher } from './codexFetcher'
import { GrokFetcher } from './grokFetcher'
import { AntigravityFetcher } from './agyFetcher'
import { getWindowSize } from './windowLayout'
import { BetaPublishGate, seedBetaResults } from './betaUpdate'
import { createBarIcon } from './trayIcon'
import { pollCcUsage, getCcPaceData, getBootstrapEstimate, CcPaceData, HistoryPoint, BOOTSTRAP_LOOKBACK_MS } from './ccPaceMeter'
import { calculateCodexPace } from './codexPaceMeter'
import { getPricingCatalogSnapshot, initializeModelPricing } from './modelPricing'
import { buildLocalUsagePayload } from './localUsagePayload'
import { displaySignature, findDisplayByOrigin, fitIntoWorkArea, upsertLayout, type DisplayInfo } from './displayLayouts'
import { pointerInHoverZone, pointerOverBounds, ULTRA_HOVER_NEAR_PX, UltraHoverController } from './ultraHoverHide'

// ---- Screenshot / Debug Mock Mode ----
// README用スクリーンショット生成のための開発専用モード。パッケージ済みアプリでは絶対に有効化されない。
// 撮影中は Ultra のホバー非表示を動かさない（カーソル位置で不透明度やクリック透過を変えない）。
const SCREENSHOT_MODE = !app.isPackaged && process.env.HUD_SCREENSHOT_MODE === '1'
// toLocaleDateString/toLocaleTimeString は OS ロケールに従うため、README用スクショの日付表記を
// 言語版と一致させたい場合は HUD_SCREENSHOT_LOCALE=ja-JP のように明示指定する（未指定時は英語）
const SCREENSHOT_LOCALE = process.env.HUD_SCREENSHOT_LOCALE ?? 'en-US'
if (SCREENSHOT_MODE) {
  // 実ユーザーの Application Support データ（トークン・履歴・設定）を絶対に触らないよう隔離する
  // ロケール毎に別プロファイルにする（Chromium は Local State に app_locale をキャッシュするため、
  // 同じ userData を使い回すと --lang / LANG を変えても古いロケールが残ってしまう）
  app.setPath('userData', join(tmpdir(), `claude-usage-hud-screenshot-${SCREENSHOT_LOCALE}`))
  // Chromium の --lang は 'ja-JP' のような地域付きコードを認識せず既定(en-US)へフォールバックするため、
  // 言語コードのみ('ja'/'en')を渡す
  app.commandLine.appendSwitch('lang', SCREENSHOT_LOCALE.split('-')[0])
  // toLocaleDateString 等 V8/ICU の既定ロケール解決は --lang スイッチだけでは効かず LANG/LC_ALL を見るため、両方設定する
  const posixLocale = `${SCREENSHOT_LOCALE.replace('-', '_')}.UTF-8`
  process.env.LANG = posixLocale
  process.env.LC_ALL = posixLocale
}

const EMPTY_USAGE: UsageData = {
  five_hour: null, seven_day: null, seven_day_oauth_apps: null, seven_day_opus: null,
  seven_day_fable: null, seven_day_sonnet: null, seven_day_cowork: null, seven_day_omelette: null,
  iguana_necktie: null, omelette_promotional: null, cinder_cove: null, tangelo: null,
  nimbus_quill: null, amber_ladder: null, extra_usage: null,
}

// stdoutがバッファリングされることがあるため、ログは直接ファイルに書き込む
// app.getPath('logs') はプラットフォームに応じた適切なディレクトリを返す
// macOS: ~/Library/Logs/<appName>/  Windows: %APPDATA%\<appName>\logs\
const LOG_DIR = app.getPath('logs')
const LOG_PATH = join(LOG_DIR, 'claude-usage-hud.log')
const LOG_MAX_BYTES = 5 * 1024 * 1024 // 5MB を超えたら起動時にローテーション
try { mkdirSync(LOG_DIR, { recursive: true }) } catch {}
function log(...args: unknown[]): void {
  const line = `[${new Date().toISOString()}] ${args.map(a => a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ')}\n`
  try { appendFileSync(LOG_PATH, line) } catch {}
  console.log(...args)
}

let tray: Tray | null = null
let hudWindow: BrowserWindow | null = null
let settingsWindow: BrowserWindow | null = null
let updateTimer: ReturnType<typeof setInterval> | null = null
let updateCheckTimer: ReturnType<typeof setInterval> | null = null
let pricingCatalogTimer: ReturnType<typeof setInterval> | null = null
let updateDownloaded = false
let dragRestoreTimer: ReturnType<typeof setTimeout> | null = null
let ultraDragActive = false

// Ultra のホバー非表示。hide()/show() は使わない（Spaces・フォーカス・最前面を崩さない）。
const ultraHover = new UltraHoverController({
  getState: () => {
    const fields = peekHoverControl()
    const win = hudWindow
    const usable = !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()
    let pointerInside = false
    let pointerNearby = false
    if (usable && win) {
      try {
        const cursor = screen.getCursorScreenPoint()
        const bounds = win.getBounds()
        pointerInside = pointerInHoverZone(cursor, bounds, ultraHover.isHidden)
        pointerNearby = pointerInside || pointerOverBounds(cursor, bounds, ULTRA_HOVER_NEAR_PX)
      } catch {
        pointerInside = false
        pointerNearby = false
      }
    }
    return {
      hoverHide: fields.ultraHoverHide,
      viewMode: fields.viewMode,
      screenshotMode: SCREENSHOT_MODE,
      windowVisible: usable,
      dragging: ultraDragActive,
      pointerInside,
      pointerNearby,
      opacityPercent: fields.opacityPercent,
      clickThrough: fields.clickThrough,
    }
  },
  setOpacity: (opacity) => {
    const win = hudWindow
    if (!win || win.isDestroyed()) return
    win.setOpacity(opacity)
  },
  setIgnoreMouseEvents: (ignore) => {
    const win = hudWindow
    if (!win || win.isDestroyed()) return
    win.setIgnoreMouseEvents(ignore, { forward: true })
  },
  schedule: (run, ms) => setInterval(() => {
    try { run() } catch (e) { log('ultra hover:', e) }
  }, ms),
  cancel: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
})

const claudeWebFetcher = new ClaudeWebFetcher()
const copilotFetcher = new GitHubCopilotFetcher()
const grokFetcher = new GrokFetcher()
const agyFetcher = new AntigravityFetcher()
const codexFetcher = new CodexFetcher()

let lastUsage: UsageData | null = null
let lastProfile: ProfileData | null = null
let lastSuccessAt: Date | null = null
let lastBeta: BetaProvidersData = { copilot: null, codex: null, grok: null, agy: null }
const betaPublishGate = new BetaPublishGate()
let lastCcPace: CcPaceData = getCcPaceData(null, null)
let ccPaceTimer: ReturnType<typeof setInterval> | null = null

// ---- Display Helper ----

function getActiveDisplayBounds(): Electron.Rectangle {
  const point = screen.getCursorScreenPoint()
  return screen.getDisplayNearestPoint(point).workArea
}

function centerOnActiveDisplay(w: number, h: number): { x: number; y: number } {
  const { x, y, width, height } = getActiveDisplayBounds()
  return {
    x: Math.round(x + (width - w) / 2),
    y: Math.round(y + (height - h) / 2)
  }
}

function getDisplayInfos(): DisplayInfo[] {
  return screen.getAllDisplays().map(d => ({ bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor }))
}

function describeDisplays(displays: DisplayInfo[]): string {
  return displays.map(d => {
    const b = d.bounds, w = d.workArea
    return `[${b.x},${b.y} ${b.width}x${b.height} @${d.scaleFactor}x work ${w.x},${w.y} ${w.width}x${w.height}]`
  }).join(' ')
}

function describeHudWindow(): string {
  if (!hudWindow || hudWindow.isDestroyed()) return 'hud=none'
  const b = hudWindow.getBounds()
  return `hud=${b.x},${b.y} ${b.width}x${b.height} visible=${hudWindow.isVisible()} minimized=${hudWindow.isMinimized()}`
}

// ディスプレイ構成が変わってから配置し直すまでの間は、OSが動かしたウィンドウ位置を記憶しない
let displayChangePending = false
let displayChangeTimer: ReturnType<typeof setTimeout> | null = null
let lastDisplaySignature: string | null = null

/** 今の表示モード・位置を、今のディスプレイ構成の配置として記憶する（settings を書き換えるだけで保存はしない） */
function rememberLayout(s: Settings): void {
  const displays = getDisplayInfos()
  let ultraDisplay = s.window.layouts?.[displaySignature(displays)]?.ultraDisplay
  if (s.viewMode === 'ultra' && hudWindow && !hudWindow.isDestroyed()) {
    const d = screen.getDisplayMatching(hudWindow.getBounds())
    ultraDisplay = { x: d.bounds.x, y: d.bounds.y }
  }
  s.window.layouts = upsertLayout(s.window.layouts, displaySignature(displays), {
    viewMode: s.viewMode,
    compactX: s.window.compactX,
    compactY: s.window.compactY,
    detailX: s.window.detailX,
    detailY: s.window.detailY,
    ultraPosition: s.window.ultraPosition,
    ultraDisplay,
  })
}

/** 記憶した配置を settings に戻す。戻した場合は Ultra を置くディスプレイの左上を返す */
function restoreLayout(s: Settings, signature: string): { restored: boolean; ultraDisplay?: { x: number; y: number } } {
  const layout = s.window.layouts?.[signature]
  if (!layout) return { restored: false }
  s.viewMode = layout.viewMode
  if (layout.compactX != null && layout.compactY != null) { s.window.compactX = layout.compactX; s.window.compactY = layout.compactY }
  if (layout.detailX != null && layout.detailY != null) { s.window.detailX = layout.detailX; s.window.detailY = layout.detailY }
  if (layout.ultraPosition) s.window.ultraPosition = layout.ultraPosition
  return { restored: true, ultraDisplay: layout.ultraDisplay }
}

// Window sizes live in windowLayout.ts so compact/detail/ultra grow with provider bars.

function getUltraSnapPosition(pos: UltraPosition, w: number, existingWin?: BrowserWindow | null, preferWorkArea?: Electron.Rectangle): { x: number; y: number } {
  let bounds: Electron.Rectangle
  if (preferWorkArea) {
    bounds = preferWorkArea
  } else if (existingWin && !existingWin.isDestroyed()) {
    const [wx, wy] = existingWin.getPosition()
    const [ww, wh] = existingWin.getSize()
    bounds = screen.getDisplayNearestPoint({ x: wx + Math.round(ww / 2), y: wy + Math.round(wh / 2) }).workArea
  } else {
    bounds = getActiveDisplayBounds()
  }
  const { x: dx, y: dy, width } = bounds
  const margin = 8
  switch (pos) {
    case 'top-left':   return { x: dx + margin, y: dy + margin }
    case 'top-right':  return { x: dx + width - w - margin, y: dy + margin }
    case 'top-center': return { x: dx + Math.round((width - w) / 2), y: dy + margin }
    default:           return { x: dx + width - w - margin, y: dy + margin }
  }
}

// ---- HUD Window ----

function getSavedPosition(mode: ViewMode, settings: Settings, w: number, h: number): { x: number; y: number } | null {
  const cx = mode === 'compact' ? settings.window.compactX : settings.window.detailX
  const cy = mode === 'compact' ? settings.window.compactY : settings.window.detailY
  if (cx == null || cy == null) return null
  // ウィンドウ全体が画面内に入るように寄せる（左上の1点だけで判定すると大半が画面外でも採用されてしまう）
  return fitIntoWorkArea({ x: cx, y: cy, width: w, height: h }, getDisplayInfos())
}

function saveWindowPosition(mode: ViewMode, px: number, py: number): void {
  if (mode === 'ultra') return  // ultra position is managed by snap, not drag
  if (displayChangePending) return  // 構成変更でOSが動かした位置は記憶しない
  const s = loadSettings()
  if (mode === 'compact') {
    s.window.compactX = px
    s.window.compactY = py
  } else {
    s.window.detailX = px
    s.window.detailY = py
  }
  rememberLayout(s)
  saveSettings(s)
}

function createHudWindow(): BrowserWindow {
  const settings = loadSettings()
  const displays = getDisplayInfos()
  const signature = displaySignature(displays)
  lastDisplaySignature = signature
  const restored = restoreLayout(settings, signature)
  if (restored.restored) saveSettings(settings)
  log('createHudWindow: displays', describeDisplays(displays), 'layout', restored.restored ? 'restored' : 'none', 'mode', settings.viewMode)
  const mode = settings.viewMode
  const { w, h } = clampHudSize(getWindowSize(mode, settings, lastUsage, lastBeta, lastCcPace))

  let pos: { x: number; y: number }
  if (mode === 'ultra') {
    const target = findDisplayByOrigin(displays, restored.ultraDisplay)
    pos = getUltraSnapPosition(settings.window.ultraPosition ?? 'top-right', w, null, target?.workArea)
  } else {
    pos = getSavedPosition(mode, settings, w, h) ?? centerOnActiveDisplay(w, h)
  }
  const { x, y } = pos

  const win = new BrowserWindow({
    width: w,
    height: h,
    x,
    y,
    frame: false,
    transparent: true,
    alwaysOnTop: settings.window.alwaysOnTop,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.setOpacity(settings.window.opacity / 100)

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // ドラッグ中は不透明化（will-move は macOS のみ・ユーザー操作時のみ発火）
  // 復元は renderer の mouseup が主系、最後の moved から 2 秒が副系。
  // moved はドラッグの途中でも飛ぶので、ここではドラッグを終わらせない。
  const endDrag = (): void => {
    ultraDragActive = false
    ultraHover.forgetPresentation()
    ultraHover.sync()
    // compact / detail のフォールバック。Ultra のホバー制御中は sync が不透明度を持つ。
    if (!ultraHover.isEngaged && !win.isDestroyed()) {
      win.setOpacity((loadSettings().window.opacity ?? 100) / 100)
    }
  }
  const scheduleDragEnd = (): void => {
    if (dragRestoreTimer) clearTimeout(dragRestoreTimer)
    dragRestoreTimer = setTimeout(() => {
      dragRestoreTimer = null
      endDrag()
    }, 2000)
  }

  win.on('will-move', () => {
    const wasHidden = ultraHover.isHidden
    ultraDragActive = true
    ultraHover.sync()
    const opacity = loadSettings().window.opacity ?? 100
    if (wasHidden || opacity < 100) {
      win.setOpacity(1.0)
      ultraHover.forgetPresentation()
    }
    scheduleDragEnd()
  })

  win.on('moved', () => {
    const [px, py] = win.getPosition()
    saveWindowPosition(loadSettings().viewMode, px, py)
    if (ultraDragActive) {
      scheduleDragEnd()
      return
    }
    // プログラムからの移動。ホバー領域がカーソルから外れたら再表示する。
    ultraHover.sync()
  })

  win.on('closed', () => {
    if (dragRestoreTimer) { clearTimeout(dragRestoreTimer); dragRestoreTimer = null }
    ultraDragActive = false
    ultraHover.reset()
    if (hudWindow === win) hudWindow = null
  })

  return win
}

function toggleHudWindow(): void {
  if (hudWindow) {
    if (hudWindow.isVisible()) {
      ultraDragActive = false
      if (dragRestoreTimer) { clearTimeout(dragRestoreTimer); dragRestoreTimer = null }
      hudWindow.hide()
      ultraHover.forgetPresentation()
      ultraHover.sync()
    } else {
      hudWindow.show()
      hudWindow.focus()
      ultraHover.sync()
    }
  } else {
    hudWindow = createHudWindow()
    hudWindow.show()
    ultraHover.sync()
  }
}

/** モード切り替え: 現在位置を保存 → リサイズ → 保存済み位置に移動 */
function switchViewMode(mode: ViewMode): void {
  const s = loadSettings()

  // 現在のモードの位置を保存（compact/detail のみ）
  if (hudWindow && !hudWindow.isDestroyed() && s.viewMode !== 'ultra') {
    const [px, py] = hudWindow.getPosition()
    if (s.viewMode === 'compact') {
      s.window.compactX = px
      s.window.compactY = py
    } else {
      s.window.detailX = px
      s.window.detailY = py
    }
  }

  s.viewMode = mode
  rememberLayout(s)
  saveSettings(s)

  if (!hudWindow || hudWindow.isDestroyed()) return

  const { w, h } = clampHudSize(getWindowSize(mode, s, lastUsage, lastBeta, lastCcPace))
  hudWindow.setSize(w, h)

  let pos: { x: number; y: number }
  if (mode === 'ultra') {
    pos = getUltraSnapPosition(s.window.ultraPosition ?? 'top-right', w, hudWindow)
  } else {
    pos = getSavedPosition(mode, s, w, h) ?? centerOnActiveDisplay(w, h)
  }
  hudWindow.setPosition(pos.x, pos.y)
  if (mode === 'ultra') {
    // Ultra を置いたディスプレイも記憶する（移動後のウィンドウで判定）
    const after = loadSettings()
    rememberLayout(after)
    saveSettings(after)
  }

  ultraHover.sync()
  hudWindow.webContents.send('mode-changed', mode)
}

/** ディスプレイの接続・取り外し・解像度変更のあと、記憶した配置に戻すか、画面内に収める */
function applyDisplayLayout(reason: string): void {
  if (!hudWindow || hudWindow.isDestroyed()) return
  const displays = getDisplayInfos()
  const signature = displaySignature(displays)
  const s = loadSettings()
  const changed = signature !== lastDisplaySignature
  lastDisplaySignature = signature
  const restored: { restored: boolean; ultraDisplay?: { x: number; y: number } } = changed ? restoreLayout(s, signature) : { restored: false }
  const before = hudWindow.getBounds()
  if (restored.restored) saveSettings(s)

  const { w, h } = clampHudSize(getWindowSize(s.viewMode, s, lastUsage, lastBeta, lastCcPace))
  hudWindow.setSize(w, h)
  let pos: { x: number; y: number }
  if (s.viewMode === 'ultra') {
    const target = findDisplayByOrigin(displays, restored.ultraDisplay)
    pos = getUltraSnapPosition(s.window.ultraPosition ?? 'top-right', w, hudWindow, target?.workArea)
  } else if (restored.restored) {
    pos = getSavedPosition(s.viewMode, s, w, h) ?? centerOnActiveDisplay(w, h)
  } else {
    // 記憶が無い構成では動かさず、はみ出している時だけ画面内へ寄せる
    const [cx, cy] = hudWindow.getPosition()
    pos = fitIntoWorkArea({ x: cx, y: cy, width: w, height: h }, displays)
  }
  hudWindow.setPosition(pos.x, pos.y)
  ultraHover.sync()
  if (restored.restored) hudWindow.webContents.send('mode-changed', s.viewMode)
  // 作業領域の小さな変化（Dock・タスクバー）では何も動かないので、ログを増やさない
  if (!changed && pos.x === before.x && pos.y === before.y && w === before.width && h === before.height) return
  log(`display change (${reason}): ${changed ? 'new configuration' : 'same configuration'}, layout ${restored.restored ? 'restored' : 'kept'};`, describeDisplays(displays), describeHudWindow())
}

function onDisplayChanged(reason: string): void {
  displayChangePending = true
  if (displayChangeTimer) clearTimeout(displayChangeTimer)
  // 接続直後は解像度・配置の通知が続けて来るので、落ち着いてからまとめて配置し直す
  displayChangeTimer = setTimeout(() => {
    displayChangeTimer = null
    try {
      applyDisplayLayout(reason)
    } finally {
      // 自分で動かした位置の 'moved' を記憶しないよう、少し待ってから解除する
      setTimeout(() => { displayChangePending = false }, 500)
    }
  }, 1500)
}

function setUltraPosition(pos: UltraPosition): void {
  const s = loadSettings()
  s.window.ultraPosition = pos
  if (hudWindow && !hudWindow.isDestroyed() && s.viewMode === 'ultra') {
    const { w } = getWindowSize('ultra', s)
    const { x, y } = getUltraSnapPosition(pos, w, hudWindow)
    hudWindow.setPosition(x, y)
    ultraHover.sync()
  }
  rememberLayout(s)
  saveSettings(s)
}

// ---- Tray ----

/**
 * macOS tray アプリでは app.quit() を window-all-closed の preventDefault が
 * ブロックする場合があるため、tray を先に破棄してから quitAndInstall() を呼ぶ。
 */
function quitAndInstall(): void {
  app.removeAllListeners('window-all-closed')
  if (tray && !tray.isDestroyed()) { tray.destroy(); tray = null }
  BrowserWindow.getAllWindows().forEach(win => { try { win.destroy() } catch {} })
  autoUpdater.quitAndInstall(false, true)
}

function buildContextMenu(): Menu {
  const s = loadSettings()
  const ultraPos = s.window.ultraPosition ?? 'top-right'

  const items: Electron.MenuItemConstructorOptions[] = [
    { label: 'Show / Hide', click: () => toggleHudWindow() },
    { type: 'separator' },
    { label: 'Compact', type: 'radio', checked: s.viewMode === 'compact', click: () => switchViewMode('compact') },
    { label: 'Detail',  type: 'radio', checked: s.viewMode === 'detail',  click: () => switchViewMode('detail') },
    { label: 'Ultra',   type: 'radio', checked: s.viewMode === 'ultra',   click: () => switchViewMode('ultra') },
  ]

  if (s.viewMode === 'ultra') {
    items.push({ type: 'separator' })
    items.push({ label: 'Top Left',   type: 'radio', checked: ultraPos === 'top-left',   click: () => setUltraPosition('top-left') })
    items.push({ label: 'Top Center', type: 'radio', checked: ultraPos === 'top-center', click: () => setUltraPosition('top-center') })
    items.push({ label: 'Top Right',  type: 'radio', checked: ultraPos === 'top-right',  click: () => setUltraPosition('top-right') })
  }

  items.push({ type: 'separator' })
  items.push({ label: 'Settings',         click: () => openSettingsWindow() })
  items.push({ label: 'Refresh Now',      click: () => { void doUpdate(); void doUpdateBeta() } })
  items.push({ label: 'Check for Updates', click: () => { autoUpdater.checkForUpdates().catch(e => log('manual update check error:', e)) } })

  if (updateDownloaded) {
    items.push({ type: 'separator' })
    items.push({ label: '✦ Restart to Update', click: () => quitAndInstall() })
  }

  items.push({ type: 'separator' })
  items.push({ label: 'Quit', click: () => app.quit() })

  return Menu.buildFromTemplate(items)
}

function createTray(): void {
  const iconPath = is.dev
    ? join(__dirname, '../../resources/tray-icon.png')
    : join(process.resourcesPath, 'resources', 'tray-icon.png')
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
  tray = new Tray(icon)
  tray.setToolTip('Claude Usage HUD')

  tray.on('click', () => toggleHudWindow())
  tray.on('right-click', () => tray!.popUpContextMenu(buildContextMenu()))
}

function updateTray(usage: UsageData, settings: Settings, isStale: boolean): void {
  if (!tray) return

  const showFields = settings.tray.showFields ?? {}
  const usageRecord = usage as unknown as Record<string, UsageEntry | null>
  const codex = lastBeta.codex

  // Windows: バーチャートアイコンを動的生成
  // macOS:  setTitle() でメニューバーにテキスト表示（setImage は機能しない）
  if (process.platform === 'win32') {
    const icon = createBarIcon(usage, settings, isStale, lastBeta)
    if (!icon.isEmpty()) tray.setImage(icon)
    // ツールチップに数値を表示
    const parts: string[] = []
    if (settings.tray.show5h && usage.five_hour)
      parts.push(`Claude 5h: ${Math.round(usage.five_hour.utilization)}%`)
    for (const field of WEEKLY_FIELD_DEFS) {
      const entry = usageRecord[field.key]
      if (showFields[field.key] && entry)
        parts.push(`Claude ${field.shortLabel}: ${Math.round(entry.utilization)}%`)
    }
    if (settings.codex?.enabled && settings.tray.showCodexPrimary && codex?.fiveHourUtilization != null)
      parts.push(`Codex ${formatCodexWindow(codex.primaryWindowMinutes)}: ${Math.round(codex.fiveHourUtilization)}%`)
    if (settings.codex?.enabled && settings.tray.showCodexSecondary && (codex?.secondaryWindowMinutes != null || codex?.fiveHourUtilization == null) && codex)
      parts.push(`Codex ${formatCodexWindow(codex.secondaryWindowMinutes)}: ${Math.round(codex.utilization)}%`)
    pushProviderTips(parts, settings, false)
    const tip = parts.length > 0
      ? `Claude Usage HUD${isStale ? ' ⚠' : ''}\n${parts.join('\n')}`
      : 'Claude Usage HUD'
    tray.setToolTip(tip)
  } else {
    // macOS: メニューバーはアイコンだけにして横幅を節約し、詳細はホバー時のツールチップへ。
    const parts: string[] = []
    if (settings.tray.show5h && usage.five_hour)
      parts.push(`Cl5h:${Math.round(usage.five_hour.utilization)}%`)
    for (const field of WEEKLY_FIELD_DEFS) {
      const entry = usageRecord[field.key]
      if (showFields[field.key] && entry)
        parts.push(`Cl${field.shortLabel.toLowerCase()}:${Math.round(entry.utilization)}%`)
    }
    if (settings.codex?.enabled && settings.tray.showCodexPrimary && codex?.fiveHourUtilization != null)
      parts.push(`Cdx${formatCodexWindow(codex.primaryWindowMinutes)}:${Math.round(codex.fiveHourUtilization)}%`)
    if (settings.codex?.enabled && settings.tray.showCodexSecondary && (codex?.secondaryWindowMinutes != null || codex?.fiveHourUtilization == null) && codex)
      parts.push(`Cdx${formatCodexWindow(codex.secondaryWindowMinutes)}:${Math.round(codex.utilization)}%`)
    pushProviderTips(parts, settings, true)
    const tip = parts.length > 0
      ? `Claude Usage HUD${isStale ? ' ⚠' : ''}\n${parts.join('\n')}`
      : 'Claude Usage HUD'
    tray.setTitle('')
    tray.setToolTip(tip)
  }
}

function pushProviderTips(parts: string[], settings: Settings, compact: boolean): void {
  const grok = lastBeta.grok
  const agy = lastBeta.agy
  if (settings.betaProviders?.grok?.enabled && (settings.tray.showGrokWeekly ?? true) && grok?.weekly) {
    parts.push(compact ? `GrokW:${Math.round(grok.weekly.utilization)}%` : `Grok weekly: ${Math.round(grok.weekly.utilization)}%`)
  }
  if (settings.betaProviders?.grok?.enabled && (settings.tray.showGrokMonthly ?? true) && grok?.monthly) {
    parts.push(compact ? `GrokM:${Math.round(grok.monthly.utilization)}%` : `Grok monthly: ${Math.round(grok.monthly.utilization)}%`)
  }
  if (settings.betaProviders?.agy?.enabled && (settings.tray.showAgy5h ?? true) && agy?.fiveHour) {
    parts.push(compact ? `Agy5h:${Math.round(agy.fiveHour.utilization)}%` : `Antigravity 5h: ${Math.round(agy.fiveHour.utilization)}%`)
  }
  if (settings.betaProviders?.agy?.enabled && (settings.tray.showAgyWeekly ?? true) && agy?.weekly) {
    parts.push(compact ? `Agy7d:${Math.round(agy.weekly.utilization)}%` : `Antigravity weekly: ${Math.round(agy.weekly.utilization)}%`)
  }
  if (settings.betaProviders?.copilot?.enabled && lastBeta.copilot && !lastBeta.copilot.unlimited) {
    const pct = Math.round(lastBeta.copilot.utilization)
    parts.push(compact ? `Cpl:${pct}%` : `Copilot: ${pct}%`)
  }
}

/** Keep the HUD on the current display when many provider bars are enabled. */
function clampHudSize(size: { w: number; h: number }): { w: number; h: number } {
  const anchor = hudWindow && !hudWindow.isDestroyed()
    ? { x: hudWindow.getPosition()[0], y: hudWindow.getPosition()[1] }
    : undefined
  const area = anchor ? screen.getDisplayNearestPoint(anchor).workArea : getActiveDisplayBounds()
  return { w: size.w, h: Math.min(size.h, Math.max(120, area.height - 8)) }
}

// ---- Settings Window ----

function openSettingsWindow(): void {
  if (settingsWindow) { settingsWindow.focus(); return }

  const sw = 480
  const sh = 560
  const { x, y } = centerOnActiveDisplay(sw, sh)

  settingsWindow = new BrowserWindow({
    width: sw,
    height: sh,
    x,
    y,
    title: 'Settings',
    backgroundColor: '#1a1a1f',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  settingsWindow.once('ready-to-show', () => settingsWindow?.show())

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    settingsWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#/settings`)
  } else {
    settingsWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/settings' })
  }

  settingsWindow.on('closed', () => { settingsWindow = null })
}

// ---- Data Update ----

/** Resize the HUD so every enabled provider bar fits. Returns the size actually applied. */
function updateHudWindowHeight(): { w: number; h: number } | null {
  if (!hudWindow || hudWindow.isDestroyed()) return null
  const s = loadSettings()
  const size = clampHudSize(getWindowSize(s.viewMode, s, lastUsage, lastBeta, lastCcPace))
  hudWindow.setSize(size.w, size.h)
  if (s.viewMode === 'ultra') {
    const { x, y } = getUltraSnapPosition(s.window.ultraPosition ?? 'top-right', size.w, hudWindow)
    hudWindow.setPosition(x, y)
  }
  ultraHover.sync()
  return size
}

function sendToHud(isStale: boolean): void {
  if (!hudWindow || hudWindow.isDestroyed()) return
  // Resize after each update so newly reported provider bars are not clipped.
  updateHudWindowHeight()
  hudWindow.webContents.send('usage-update', {
    usage: lastUsage,
    profile: lastProfile,
    lastSuccessAt: lastSuccessAt?.toISOString() ?? null,
    isStale,
    beta: lastBeta,
    ccPace: lastCcPace,
  })
}

let ccPaceBootstrapAttempted = false

async function updateCcPace(): Promise<void> {
  if (SCREENSHOT_MODE) return
  const settings = loadSettings()

  // 初回起動時: 過去のJSONL+利用履歴からまとめてキャリブレーションのタネを作る
  if (!ccPaceBootstrapAttempted && !settings.ccPaceCalibration) {
    const resetsAt = lastUsage?.five_hour?.resets_at
    if (resetsAt) {
      await pollCcUsage(BOOTSTRAP_LOOKBACK_MS)
      const history: HistoryPoint[] = getUsageHistory(2)
        .filter(r => r.five_hour != null)
        .map(r => ({
          recordedAt: new Date(r.recorded_at.replace(' ', 'T') + 'Z').getTime(),
          fiveHour: r.five_hour,
        }))
      const bootstrap = getBootstrapEstimate(history, resetsAt)
      log('cc-pace bootstrap:', bootstrap)
      if (bootstrap.sampleCount > 0 && bootstrap.estimatedLimitTokens != null) {
        settings.ccPaceCalibration = {
          estimatedLimitTokens: bootstrap.estimatedLimitTokens,
          estimatedLimitUsd: bootstrap.estimatedLimitUsd ?? undefined,
          sampleCount: bootstrap.sampleCount,
          updatedAt: new Date().toISOString(),
        }
        saveSettings(settings)
      }
      ccPaceBootstrapAttempted = true
    }
  } else {
    await pollCcUsage()
  }

  lastCcPace = getCcPaceData(
    lastUsage?.five_hour?.utilization ?? null,
    lastUsage?.five_hour?.resets_at ?? null,
    settings.ccPaceCalibration?.estimatedLimitTokens ?? null,
    settings.ccPaceCalibration?.estimatedLimitUsd ?? null,
    settings.ccPaceCalibration?.sampleCount ?? 0,
    settings.ccPaceCalibration?.lastResetsAt ?? null,
    lastSuccessAt?.getTime() ?? null
  )
  if (lastCcPace.calibratedNow && lastCcPace.estimatedLimitTokens != null) {
    settings.ccPaceCalibration = {
      estimatedLimitTokens: lastCcPace.estimatedLimitTokens,
      estimatedLimitUsd: lastCcPace.estimatedLimitUsd ?? undefined,
      sampleCount: lastCcPace.sampleCount,
      lastResetsAt: lastUsage?.five_hour?.resets_at ?? undefined,
      updatedAt: new Date().toISOString(),
    }
    saveSettings(settings)
  }
  sendToHud(lastUsage == null)
}

async function doUpdate(): Promise<void> {
  if (SCREENSHOT_MODE) return
  const settings = loadSettings()

  try {
    const webResult = await claudeWebFetcher.fetchData()
    if (webResult.usage) {
      lastUsage = webResult.usage
      if (webResult.profile) lastProfile = webResult.profile
      lastSuccessAt = new Date()
      saveUsageHistory(webResult.usage)
      updateTray(webResult.usage, settings, false)
      checkAlerts(webResult.usage, settings)
      sendToHud(false)
      log('doUpdate: web fetch OK')
      return
    }
    log('doUpdate: web fetch returned no data (loginStatus:', webResult.loginStatus, ')')
  } catch (err) {
    log('doUpdate: web fetch error:', err)
  }

  // データ取得失敗: キャッシュがあれば stale 表示
  if (lastUsage) {
    updateTray(lastUsage, settings, true)
    sendToHud(true)
  } else {
    if (process.platform !== 'win32') tray?.setTitle('--')
  }
}

async function doUpdateBeta(): Promise<void> {
  if (SCREENSHOT_MODE) return
  const generation = betaPublishGate.begin()
  const settings = loadSettings()
  const bp = settings.betaProviders ?? {}
  // Keep the previous Antigravity reading until its slower CLI poll returns.
  // Publishing a blank snapshot here removed agy7d for a few seconds every cycle.
  const results = seedBetaResults(lastBeta, {
    copilot: bp.copilot?.enabled ?? false,
    codex: settings.codex?.enabled ?? false,
    grok: bp.grok?.enabled ?? false,
    agy: bp.agy?.enabled ?? false,
  })
  const publish = (): void => {
    if (!betaPublishGate.isCurrent(generation)) return
    lastBeta = { ...results }
    const current = loadSettings()
    if (lastUsage) updateTray(lastUsage, current, false)
    sendToHud(lastUsage == null)
  }

  await Promise.all([
    (async () => {
      if (!bp.copilot?.enabled) return
      try {
        results.copilot = await copilotFetcher.fetchData()
        log('doUpdateBeta: copilot=', results.copilot)
      } catch (e) {
        log('doUpdateBeta: copilot error:', e)
      }
      publish()
    })(),
    (async () => {
      if (!settings.codex?.enabled) return
      try {
        const codex = await codexFetcher.fetchData()
        if (codex) {
          const observedAt = Date.now()
          saveCodexUsageHistory(codex, observedAt)
          const history = getCodexPaceHistory(observedAt - 60 * 60 * 1000)
          codex.pace = calculateCodexPace(
            codex.fiveHourUtilization,
            codex.fiveHourResetDate,
            history,
            observedAt
          )
        }
        results.codex = codex
        log('doUpdateBeta: codex=', results.codex)
      } catch (e) {
        log('doUpdateBeta: codex error:', e)
      }
      publish()
    })(),
    (async () => {
      if (!bp.grok?.enabled) return
      try {
        results.grok = await grokFetcher.fetchData()
        log('doUpdateBeta: grok=', results.grok?.status)
      } catch (e) {
        log('doUpdateBeta: grok error:', e)
      }
      publish()
    })(),
    (async () => {
      if (!bp.agy?.enabled) return
      try {
        results.agy = await agyFetcher.fetchData()
        log('doUpdateBeta: agy=', results.agy?.status)
      } catch (e) {
        log('doUpdateBeta: agy error:', e)
      }
      publish()
    })(),
  ])

  if (!betaPublishGate.isCurrent(generation)) return
  publish()
  checkBetaAlerts(results, settings)
}

function notifyUsage(label: string, utilization: number, threshold: number | undefined): void {
  if (threshold == null || utilization < threshold) return
  new Notification({ title: 'Claude Usage HUD', body: `${label} usage is at ${Math.round(utilization)}% (threshold: ${threshold}%)` }).show()
}

function checkBetaAlerts(beta: BetaProvidersData, settings: Settings): void {
  const codex = beta.codex
  if (codex) {
    if (codex.fiveHourUtilization != null) {
      notifyUsage(`Codex ${formatCodexWindow(codex.primaryWindowMinutes)}`, codex.fiveHourUtilization, settings.alerts['codex_primary'])
    }
    if (codex.secondaryWindowMinutes != null || codex.fiveHourUtilization == null) {
      notifyUsage(`Codex ${formatCodexWindow(codex.secondaryWindowMinutes)}`, codex.utilization, settings.alerts['codex_secondary'])
    }
  }
  if (beta.grok?.weekly) notifyUsage('Grok weekly', beta.grok.weekly.utilization, settings.alerts['grok_weekly'])
  if (beta.grok?.monthly) notifyUsage('Grok monthly', beta.grok.monthly.utilization, settings.alerts['grok_monthly'])
  if (beta.agy?.fiveHour) notifyUsage('Antigravity 5h', beta.agy.fiveHour.utilization, settings.alerts['agy_5h'])
  if (beta.agy?.weekly) notifyUsage('Antigravity weekly', beta.agy.weekly.utilization, settings.alerts['agy_weekly'])
  if (beta.copilot && !beta.copilot.unlimited) notifyUsage('GitHub Copilot', beta.copilot.utilization, settings.alerts['copilot'])
}

function formatCodexWindow(minutes: number | null): string {
  if (minutes == null) return '%'
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

function scheduleUpdates(): void {
  if (updateTimer) clearInterval(updateTimer)

  const settings = loadSettings()
  const intervalMs = (settings.updateIntervalMinutes ?? 5) * 60 * 1000

  // 起動直後の即時呼び出しは429になりやすいので3秒後に初回実行
  setTimeout(doUpdate, 3000)
  // Beta providers は Claude より少し遅らせて起動直後の負荷を分散
  setTimeout(doUpdateBeta, 8000)
  updateTimer = setInterval(() => { doUpdate(); doUpdateBeta() }, intervalMs)
}

function scheduleCcPaceUpdates(): void {
  if (ccPaceTimer) clearInterval(ccPaceTimer)
  const run = (): void => { updateCcPace().catch(e => log('updateCcPace error:', e)) }
  setTimeout(run, 1000)
  ccPaceTimer = setInterval(run, 30 * 1000)
}

// ---- Alerts ----

function checkAlerts(usage: UsageData, settings: Settings): void {
  const usageRecord = usage as unknown as Record<string, UsageEntry | null>

  // 5-hour
  const fiveHourThreshold = settings.alerts?.['five_hour']
  if (fiveHourThreshold && usage.five_hour && usage.five_hour.utilization >= fiveHourThreshold) {
    new Notification({
      title: 'Claude Usage HUD',
      body: `5-hour usage is at ${Math.round(usage.five_hour.utilization)}% (threshold: ${fiveHourThreshold}%)`
    }).show()
  }

  // Weekly fields (dynamic)
  for (const field of WEEKLY_FIELD_DEFS) {
    const entry = usageRecord[field.key]
    const threshold = settings.alerts?.[field.key]
    if (entry && threshold && entry.utilization >= threshold) {
      new Notification({
        title: 'Claude Usage HUD',
        body: `${field.labelEn} usage is at ${Math.round(entry.utilization)}% (threshold: ${threshold}%)`
      }).show()
    }
  }

  // Extra usage
  const extraThreshold = settings.alerts?.['extra_usage']
  if (extraThreshold && usage.extra_usage?.is_enabled && usage.extra_usage.utilization != null && usage.extra_usage.utilization >= extraThreshold) {
    new Notification({
      title: 'Claude Usage HUD',
      body: `Extra usage is at ${Math.round(usage.extra_usage.utilization)}% (threshold: ${extraThreshold}%)`
    }).show()
  }
}

// ---- IPC Handlers ----

ipcMain.handle('get-usage', () => ({ usage: lastUsage, profile: lastProfile }))
ipcMain.handle('get-history', (_e, days: number) => getUsageHistory(days))
ipcMain.handle('get-settings', () => loadSettings())
ipcMain.handle('save-settings', (_e, settings: Settings) => {
  // 設定画面は開いた時点の設定を丸ごと送ってくる。設定画面で編集しない表示モード・位置・
  // ディスプレイ構成ごとの配置は、開いている間に変わっていても古い値で上書きしないよう今の値を残す
  const current = loadSettings()
  settings.viewMode = current.viewMode
  settings.window = {
    ...settings.window,
    compactX: current.window.compactX,
    compactY: current.window.compactY,
    detailX: current.window.detailX,
    detailY: current.window.detailY,
    ultraPosition: current.window.ultraPosition,
    layouts: current.window.layouts,
  }
  saveSettings(settings)
  app.setLoginItemSettings({
    openAtLogin: settings.launchAtLogin ?? false,
    ...(process.platform === 'win32' ? { path: process.execPath } : {})
  })
  scheduleUpdates()
  if (hudWindow && !hudWindow.isDestroyed()) {
    const s = loadSettings()
    hudWindow.setAlwaysOnTop(s.window.alwaysOnTop)
    ultraHover.forgetPresentation()
    ultraHover.sync()
    if (!ultraHover.isEngaged) hudWindow.setOpacity(s.window.opacity / 100)
    const { w, h } = clampHudSize(getWindowSize(s.viewMode, s, lastUsage, lastBeta, lastCcPace))
    hudWindow.setSize(w, h)
    if (s.viewMode === 'ultra') {
      const { x, y } = getUltraSnapPosition(s.window.ultraPosition ?? 'top-right', w, hudWindow)
      hudWindow.setPosition(x, y)
    }
    // 言語変更等を HUD に即時反映
    hudWindow.webContents.send('settings-changed', s)
  }
})
ipcMain.handle('set-view-mode', (_e, mode: ViewMode) => switchViewMode(mode))
ipcMain.handle('refresh', () => { void doUpdate(); void doUpdateBeta() })
ipcMain.handle('open-settings', () => openSettingsWindow())
ipcMain.handle('close-hud', () => hudWindow?.hide())
ipcMain.handle('auto-detect-token', () => getTokenFromCredentials())
ipcMain.handle('open-external', (_e, url: string) => shell.openExternal(url))
ipcMain.handle('show-login-window', () => claudeWebFetcher.showLoginWindow())
ipcMain.handle('hide-login-window', () => claudeWebFetcher.hideLoginWindow())
ipcMain.handle('get-login-status', () => claudeWebFetcher.getLoginStatus())
ipcMain.handle('get-app-version', () => app.getVersion())
ipcMain.handle('check-for-updates', () => autoUpdater.checkForUpdates().catch(e => log('update check error:', e)))
ipcMain.handle('get-pricing-catalog', () => getPricingCatalogSnapshot())
ipcMain.handle('refresh-pricing-catalog', async () => {
  await initializeModelPricing(app.getPath('userData'), log)
  return getPricingCatalogSnapshot()
})
ipcMain.handle('install-update', () => quitAndInstall())
ipcMain.on('set-ignore-mouse-events', (event, ignore: boolean) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return
  // Ultra のホバー非表示中は main が透過を持つ。レンダラーの後追いで戻さない。
  if (win === hudWindow && ultraHover.isEngaged) return
  win.setIgnoreMouseEvents(ignore, { forward: true })
})
ipcMain.on('set-window-opacity', (event, opacity: number) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return
  if (win === hudWindow && ultraHover.isEngaged) return
  if (typeof opacity !== 'number' || !Number.isFinite(opacity)) return
  win.setOpacity(opacity)
})
ipcMain.on('sample-ultra-hover', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win !== hudWindow || win.isDestroyed()) return
  ultraHover.notePointerActivity()
})
// Beta providers
ipcMain.handle('get-beta-data', () => lastBeta)
ipcMain.handle('get-cc-pace-data', () => lastCcPace)
ipcMain.handle('get-copilot-login-status', () => copilotFetcher.getLoginStatus())
ipcMain.handle('get-grok-login-status', () => grokFetcher.getLoginStatus())
ipcMain.handle('get-agy-login-status', () => agyFetcher.getLoginStatus())
ipcMain.handle('get-codex-login-status', () => codexFetcher.getLoginStatus())
ipcMain.handle('get-codex-auth-state', () => codexFetcher.getAuthState())
ipcMain.handle('show-copilot-login-window', () => copilotFetcher.showLoginWindow())
ipcMain.handle('hide-copilot-login-window', () => copilotFetcher.hideLoginWindow())
ipcMain.handle('show-codex-login-window', () => codexFetcher.showLoginWindow())
ipcMain.handle('hide-codex-login-window', () => codexFetcher.hideLoginWindow())

// デバッグ専用: 任意の使用率・リセット時刻を注入する（パッケージ済みビルドでは常に拒否）。
// スクリーンショット撮影や表示崩れ確認のため、DevTools コンソールから
// window.api.debugSetMockUsage({ usage: { five_hour: { utilization: 90, resets_at: ... } } }) のように呼び出す。
ipcMain.handle('debug-set-mock-usage', (_e, payload: {
  usage?: Partial<UsageData>
  profile?: ProfileData
  beta?: BetaProvidersData
  ccPace?: CcPaceData
}) => {
  if (app.isPackaged) return { ok: false, error: 'debug mock is unavailable in packaged builds' }
  if (payload.usage) lastUsage = { ...EMPTY_USAGE, ...(lastUsage ?? {}), ...payload.usage }
  if (payload.profile) lastProfile = payload.profile
  if (payload.beta) lastBeta = payload.beta
  if (payload.ccPace) lastCcPace = payload.ccPace
  lastSuccessAt = new Date()
  sendToHud(false)
  return { ok: true }
})

// ---- App Lifecycle ----

// ---- Auto Updater ----

function broadcastToWindows(channel: string, ...args: unknown[]): void {
  for (const win of [hudWindow, settingsWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  }
}

// 単価表(modelPricing.json)はGitHub raw経由でも配信されるため、アプリのバージョンアップ無しに
// 半日おきの再チェックだけで新モデル・新単価に追随できる。
const PRICING_CATALOG_RECHECK_MS = 12 * 60 * 60 * 1000

function schedulePricingCatalogRefresh(): void {
  if (pricingCatalogTimer) clearInterval(pricingCatalogTimer)
  pricingCatalogTimer = setInterval(async () => {
    const before = getPricingCatalogSnapshot().status
    const status = await initializeModelPricing(app.getPath('userData'), log)
    if (status.updatedAt !== before.updatedAt || status.source !== before.source) {
      log('Pricing catalog refreshed:', status)
      broadcastToWindows('pricing-catalog-updated', getPricingCatalogSnapshot())
    }
  }, PRICING_CATALOG_RECHECK_MS)
}

function setupAutoUpdater(): void {
  if (is.dev) {
    log('autoUpdater: skipped in dev mode')
    return
  }

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    log('autoUpdater: checking for update')
    broadcastToWindows('update-status', { state: 'checking' })
  })

  autoUpdater.on('update-available', (info) => {
    log('autoUpdater: update available', info.version)
    broadcastToWindows('update-status', { state: 'available', version: info.version })
    new Notification({
      title: 'Claude Usage HUD',
      body: `v${info.version} が利用可能です。バックグラウンドでダウンロードしています...`
    }).show()
  })

  autoUpdater.on('update-not-available', () => {
    log('autoUpdater: up to date')
    broadcastToWindows('update-status', { state: 'not-available' })
  })

  autoUpdater.on('download-progress', (progress) => {
    broadcastToWindows('update-status', { state: 'downloading', percent: Math.round(progress.percent) })
  })

  autoUpdater.on('update-downloaded', (info) => {
    log('autoUpdater: update downloaded', info.version)
    updateDownloaded = true
    broadcastToWindows('update-status', { state: 'downloaded', version: info.version })
    new Notification({
      title: 'Claude Usage HUD',
      body: `v${info.version} のダウンロード完了。トレイメニューから再起動して適用できます。`
    }).show()
  })

  autoUpdater.on('error', (err) => {
    log('autoUpdater: error', err.message)
    broadcastToWindows('update-status', { state: 'error', message: err.message })
  })

  // 起動30秒後に初回チェック、その後4時間ごと
  const scheduleUpdateCheck = (): void => {
    if (updateCheckTimer) clearInterval(updateCheckTimer)
    const settings = loadSettings()
    if (!(settings.autoUpdate ?? true)) return

    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(e => log('autoUpdater initial check error:', e))
      updateCheckTimer = setInterval(() => {
        const s = loadSettings()
        if (s.autoUpdate ?? true) {
          autoUpdater.checkForUpdates().catch(e => log('autoUpdater periodic check error:', e))
        }
      }, 4 * 60 * 60 * 1000)
    }, 30 * 1000)
  }

  scheduleUpdateCheck()
}

// ---- Local API Server (localhost only, for Claude Code skill integration) ----

const LOCAL_API_PORT = 49485

function startLocalApiServer(): void {
  const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET' || req.url !== '/usage') {
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    })
    res.end(JSON.stringify(buildLocalUsagePayload({
      usage: lastUsage,
      lastUpdated: lastSuccessAt?.toISOString() ?? null,
      beta: lastBeta,
      claudePace: lastCcPace,
    })))
  })

  server.listen(LOCAL_API_PORT, '127.0.0.1', () => {
    log(`Local API server listening on http://127.0.0.1:${LOCAL_API_PORT}/usage`)
  })

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      log(`Local API port ${LOCAL_API_PORT} already in use, skipping`)
    } else {
      log('Local API server error:', err)
    }
  })
}

// ---- Screenshot Mode (README用の画面キャプチャ生成、開発専用) ----
//
// Usage: HUD_SCREENSHOT_MODE=1 npm run dev
// docs/screenshots/*.png に compact/ultra/detail/settings の4枚を書き出して自動終了する。
// SCREENSHOT_MODE が false のときはこの関数群は一切呼ばれない。

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function isoInHours(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()
}

function buildScreenshotSettings(base: Settings): Settings {
  return {
    ...base,
    viewMode: 'compact',
    theme: 'dark',
    language: SCREENSHOT_LOCALE.startsWith('ja') ? 'ja' : 'en',
    tray: {
      ...base.tray,
      show5h: true,
      showExtra: true,
      showFields: {
        seven_day: true,
        seven_day_oauth_apps: true,
        seven_day_opus: true,
        seven_day_sonnet: false,
        seven_day_cowork: false,
        seven_day_omelette: false,
        iguana_necktie: false,
        omelette_promotional: false,
      },
      showCodexPrimary: true,
      showCodexSecondary: true,
      showCodexCredits: true,
      showGrokWeekly: true,
      showGrokMonthly: true,
      showAgy5h: true,
      showAgyWeekly: true,
    },
    // 前回の撮影で記憶した配置を戻すと、compact のはずの1枚目が detail のまま撮られる
    window: { ...base.window, ultraPosition: 'top-right', layouts: {} },
    betaProviders: {
      copilot: { enabled: true },
      grok: { enabled: true },
      agy: { enabled: true },
    },
    codex: { enabled: true },
    alerts: { five_hour: 90, seven_day: 90 },
  }
}

function buildScreenshotUsage(): UsageData {
  return {
    ...EMPTY_USAGE,
    five_hour: { utilization: 62, resets_at: isoInHours(1.8) },
    seven_day: { utilization: 41, resets_at: isoInHours(3.2 * 24) },
    seven_day_oauth_apps: { utilization: 28, resets_at: isoInHours(3.2 * 24) },
    seven_day_opus: { utilization: 15, resets_at: isoInHours(3.2 * 24) },
    extra_usage: { is_enabled: true, monthly_limit: 2000, used_credits: 164, utilization: 8.2, currency: 'USD' },
  }
}

function buildScreenshotProfile(): ProfileData {
  return {
    account: { display_name: 'Demo User', email: 'demo@example.com', has_claude_max: true, has_claude_pro: true },
    organization: { uuid: 'demo-org', name: 'Demo Workspace', rate_limit_tier: 'default_max_5x' },
  }
}

function buildScreenshotBeta(): BetaProvidersData {
  return {
    copilot: { used: 220, limit: 500, utilization: 44, resetDate: isoInHours(12 * 24), planType: 'business' },
    // 週次のみ（月次枠を返さないプラン）。リセットは約4.5日後。
    grok: {
      status: 'ok',
      planType: 'SuperGrok',
      weekly: { utilization: 28, resetDate: isoInHours(4.5 * 24) },
      monthly: null,
    },
    // 5h は残り約4.1時間、週次は残り約4.6日（どちらも枠の内側）。
    agy: {
      status: 'ok',
      version: null,
      fiveHour: { utilization: 18, resetDate: isoInHours(4.1) },
      weekly: { utilization: 34, resetDate: isoInHours(4.6 * 24) },
    },
    codex: {
      used: 52, limit: 100, utilization: 52, resetDate: isoInHours(2 * 24), unit: '7d',
      fiveHourUtilization: 35, fiveHourResetDate: isoInHours(2.1),
      primaryWindowMinutes: 300, secondaryWindowMinutes: 10080, planType: 'plus',
      creditBalance: 222.68, creditsUnlimited: false, hasCredits: true,
      rateLimitResetCreditsAvailable: 2,
      pace: {
        provider: 'codex', source: 'codex-rate-limit-delta', available: true,
        burnRatePercentPerMin: 0.18, minutesToLimit: 361, minutesToReset: 126,
        sampleWindowMinutes: 15, sampleCount: 4,
      },
    },
  }
}

function buildScreenshotCcPace(): CcPaceData {
  return {
    provider: 'claude', source: 'claude-code-jsonl',
    available: true, paceTokensInBlock: 148_000, burnRatePerMin: 1250, burnRateCostPerMin: 0.42,
    minutesToLimit: 95, minutesToReset: 140, estimatedLimitTokens: 620_000, estimatedLimitUsd: 18.5,
    calibratedNow: false, sampleCount: 6,
    pricingCatalog: { source: 'bundled', updatedAt: '2026-08-26', reference: 'https://platform.claude.com/docs/en/about-claude/pricing' },
    pricingFallbackModels: [], unpricedModels: [],
  }
}

/** 直近7日分、2時間おきの合成履歴（5hはノコギリ波、週次系はゆるやかな右肩上がり）。 */
function buildScreenshotHistory(): { recordedAt: string; usage: UsageData }[] {
  const points: { recordedAt: string; usage: UsageData }[] = []
  const totalHours = 7 * 24
  const stepHours = 2
  for (let h = totalHours; h >= 0; h -= stepHours) {
    const t = Date.now() - h * 60 * 60 * 1000
    const progress = (totalHours - h) / totalHours // 0 (7日前) -> 1 (現在)
    const fiveHourPhase = ((totalHours - h) % 5) / 5 // 0 -> 1 のノコギリ波（5hごとにリセット）
    const five = Math.min(96, Math.round(8 + fiveHourPhase * 80 + Math.random() * 5))
    const sevenDay = Math.min(88, Math.round(4 + progress * 44 + Math.random() * 4))
    const oauth = Math.min(80, Math.round(3 + progress * 30 + Math.random() * 3))
    const opus = Math.min(55, Math.round(progress * 18 + Math.random() * 3))
    const extra = Math.min(35, Math.round(progress * 9 + Math.random() * 2))
    points.push({
      recordedAt: new Date(t).toISOString().slice(0, 19).replace('T', ' '),
      usage: {
        ...EMPTY_USAGE,
        five_hour: { utilization: five, resets_at: null },
        seven_day: { utilization: sevenDay, resets_at: null },
        seven_day_oauth_apps: { utilization: oauth, resets_at: null },
        seven_day_opus: { utilization: opus, resets_at: null },
        extra_usage: { is_enabled: true, monthly_limit: 2000, used_credits: 0, utilization: extra, currency: 'USD' },
      },
    })
  }
  return points
}

async function captureWindow(win: BrowserWindow, filePath: string, waitMs = 400): Promise<void> {
  await sleep(waitMs)
  const image = await win.webContents.capturePage()
  writeFileSync(filePath, image.toPNG())
  log('screenshot saved:', filePath)
}

// SettingsView/DetailView 自身が overflowY:auto の 100vh コンテナなので、body ではなく #root 直下の実コンテンツ高さを見る
async function measureContentHeight(win: BrowserWindow): Promise<number> {
  return win.webContents.executeJavaScript(
    '(document.getElementById("root")?.firstElementChild?.scrollHeight ?? document.body.scrollHeight)'
  ) as Promise<number>
}

/**
 * ウィンドウ固定サイズより中身が縦に伸びる画面（設定・使用履歴チャート展開時）を、全体が収まる高さまでリサイズしてから撮る。
 * macOS はウィンドウの高さを画面のワークエリア内に収まるようクランプするため（実測: 高さ1700超の要求が~1014pt相当まで
 * クランプされた）、それを超える高さが必要な場合はページ全体が1枚に収まるようズームを下げてから撮影する
 * （言語によって文言の折り返しでコンテンツの高さが変わり、日本語版だけワークエリアを超えて途中で切れることがあった）。
 */
async function captureFullPage(win: BrowserWindow, filePath: string): Promise<void> {
  await sleep(400)
  const [w] = win.getContentSize()
  win.setPosition(win.getPosition()[0], 0)
  const maxDip = Math.max(560, screen.getDisplayMatching(win.getBounds()).workAreaSize.height - 20)

  const contentHeight = await measureContentHeight(win) // zoom=1 の実測CSS px高さ（ズームを変えてもこの値自体はほぼ変わらない）
  let zoom = 1
  let targetHeight = Math.ceil(contentHeight)
  if (targetHeight > maxDip) {
    // Grok / Antigravity の設定行でページがさらに長くなる。0.5 だと日本語版がワークエリアを超えて切れる。
    zoom = Math.max(0.25, (maxDip - 10) / contentHeight)
    win.webContents.setZoomFactor(zoom)
    await sleep(200)
    targetHeight = Math.min(maxDip, Math.ceil(contentHeight * zoom))
  }
  win.setContentSize(w, targetHeight)
  await sleep(250)
  await captureWindow(win, filePath, 250)
  if (zoom !== 1) win.webContents.setZoomFactor(1)
}

async function clickButtonContaining(win: BrowserWindow, candidates: string[]): Promise<void> {
  await win.webContents.executeJavaScript(`
    (() => {
      const candidates = ${JSON.stringify(candidates)};
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && candidates.some(c => b.textContent.includes(c)));
      if (btn) btn.click();
    })();
  `)
}

/** 固定 sleep だけに頼らず、DOM に要素が現れるまでポーリングする（見つからなければ timeoutMs で諦める）。 */
async function waitForSelector(win: BrowserWindow, selector: string, timeoutMs = 3000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const found = await win.webContents.executeJavaScript(`!!document.querySelector(${JSON.stringify(selector)})`)
    if (found) return true
    await sleep(100)
  }
  return false
}

/** デモのバーラベルが描画されるまで待つ（プレースホルダの "Grok" / "Agy" では一致しない）。 */
async function waitForTexts(win: BrowserWindow, texts: string[], timeoutMs = 4000): Promise<boolean> {
  const start = Date.now()
  const probe = `(() => { const body = document.body ? document.body.innerText : ''; return ${JSON.stringify(texts)}.every(t => body.includes(t)); })()`
  while (Date.now() - start < timeoutMs) {
    if (win.isDestroyed()) return false
    try {
      if (await win.webContents.executeJavaScript(probe)) return true
    } catch { /* ページ未ロード */ }
    await sleep(100)
  }
  log('screenshot: timed out waiting for text:', texts.join(', '))
  return false
}

/** 設定画面の Copilot / Grok / Antigravity トグルがオンになるまで待つ（言語反映後の高さで測るため）。 */
async function waitForEnabledBetaToggles(win: BrowserWindow, timeoutMs = 4000): Promise<boolean> {
  const start = Date.now()
  const probe = `(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const on = (name) => labels.some(l => (l.textContent || '').includes(name) && l.querySelector('input[type="checkbox"]')?.checked);
    return on('GitHub Copilot') && on('Grok') && on('Antigravity');
  })()`
  while (Date.now() - start < timeoutMs) {
    if (win.isDestroyed()) return false
    try {
      if (await win.webContents.executeJavaScript(probe)) return true
    } catch { /* ページ未ロード */ }
    await sleep(100)
  }
  log('screenshot: timed out waiting for beta provider toggles')
  return false
}

async function waitForHudSize(win: BrowserWindow, height: number): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < 2000) {
    if (win.getSize()[1] >= height - 1) return
    await sleep(50)
  }
}

/**
 * 計算上の高さより中身が長いときだけ広げる。ワークエリアに収まらない場合は
 * captureFullPage と同じくズームを下げて、下端のバーが切れないようにする。
 */
async function growHudToFit(win: BrowserWindow): Promise<void> {
  const content = await measureContentHeight(win)
  const [, contentH] = win.getContentSize()
  if (content <= contentH + 1) return
  const maxDip = Math.max(160, screen.getDisplayMatching(win.getBounds()).workAreaSize.height - 8)
  let target = Math.ceil(content)
  let zoomed = false
  if (target > maxDip) {
    const zoom = Math.max(0.25, (maxDip - 10) / content)
    win.webContents.setZoomFactor(zoom)
    await sleep(200)
    target = Math.min(maxDip, Math.ceil(content * zoom))
    zoomed = true
  }
  const [outerW, outerH] = win.getSize()
  win.setSize(outerW, target + Math.max(0, outerH - contentH))
  await sleep(150)
  if (zoomed) return
  const fitted = await measureContentHeight(win)
  const visible = win.getContentSize()[1]
  if (fitted > visible + 2) log('screenshot: content still taller than window', { fitted, visible })
}

/** バーが見えてから高さを確定し、リサイズが反映されてから撮る。 */
async function captureSettledHud(filePath: string, labels: string[]): Promise<void> {
  if (!hudWindow || hudWindow.isDestroyed()) return
  if (hudWindow.webContents.getZoomFactor() !== 1) hudWindow.webContents.setZoomFactor(1)
  const size = updateHudWindowHeight()
  await waitForTexts(hudWindow, labels)
  // バーが出た時点で usage の購読は済んでいる。時刻表示を載せるためもう一度 push し、その高さで確定する。
  sendToHud(false)
  const applied = updateHudWindowHeight() ?? size
  if (applied) await waitForHudSize(hudWindow, applied.h)
  await growHudToFit(hudWindow)
  await captureWindow(hudWindow, filePath)
  if (!hudWindow.isDestroyed() && hudWindow.webContents.getZoomFactor() !== 1) hudWindow.webContents.setZoomFactor(1)
}

async function runScreenshotMode(): Promise<void> {
  const outDir = join(app.getAppPath(), 'docs', 'screenshots', SCREENSHOT_LOCALE.startsWith('ja') ? 'ja' : 'en')
  mkdirSync(outDir, { recursive: true })

  const settings = buildScreenshotSettings(loadSettings())
  saveSettings(settings)

  lastUsage = buildScreenshotUsage()
  lastProfile = buildScreenshotProfile()
  lastBeta = buildScreenshotBeta()
  lastCcPace = buildScreenshotCcPace()
  lastSuccessAt = new Date()
  debugClearHistory() // 隔離プロファイルを使い回した場合に前回実行分の合成履歴が残らないようにする
  debugSeedHistory(buildScreenshotHistory())

  const hud = createHudWindow()
  hudWindow = hud
  hud.show()
  if (hud.webContents.isLoading()) {
    await new Promise<void>(resolve => hud.webContents.once('did-finish-load', () => resolve()))
  }
  await sleep(200)
  sendToHud(false) // lastSuccessAt 等をレンダラーへ push（初回 getUsage() には含まれないため）

  await captureSettledHud(join(outDir, 'compact.png'), ['Grok W', 'Agy 5h', 'Agy 7d'])

  switchViewMode('ultra')
  await captureSettledHud(join(outDir, 'ultra.png'), ['GkW', 'A5h', 'A7d'])

  switchViewMode('detail')
  // 詳細は getBetaData() を別途取るので、週次/5h の実ラベルが出てから履歴を開く
  await waitForTexts(hud, ['Grok weekly', 'Antigravity 5h', 'Antigravity weekly'])
  updateHudWindowHeight()
  await clickButtonContaining(hud, ['Usage History', '使用履歴'])
  // 固定 sleep だけに頼らず、getHistory() の IPC 往復 + Recharts のレイアウトが終わって
  // 実際にグラフの線が描画されるまで待ってから撮影する
  await waitForSelector(hud, '.recharts-line')
  await sleep(200)
  // 履歴チャートを開くとウィンドウ固定サイズより中身が縦に伸びるため、撮影時だけ全体が入る高さへ広げる
  await captureFullPage(hud, join(outDir, 'detail.png'))

  openSettingsWindow()
  if (settingsWindow) {
    await waitForEnabledBetaToggles(settingsWindow)
    if (!settingsWindow.isDestroyed() && !settingsWindow.isVisible()) settingsWindow.show()
    await captureFullPage(settingsWindow, join(outDir, 'settings.png'))
  }

  log('Screenshot mode complete:', outDir)
}

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  // シングルインスタンスロック確定後に実行（二重起動時の敗者プロセスによるレースを避ける）
  try {
    if (statSync(LOG_PATH).size > LOG_MAX_BYTES) {
      renameSync(LOG_PATH, `${LOG_PATH}.old`)
    }
  } catch {}

  // もう一度起動されたら、既に動いている側でHUDを必ず見える状態にする。
  // ウィンドウが閉じられていたら作り直し、画面外にあれば画面内へ寄せる（以前は閉じた後だと何も起きなかった）
  app.on('second-instance', () => {
    if (!hudWindow || hudWindow.isDestroyed()) {
      hudWindow = createHudWindow()
    } else {
      const b = hudWindow.getBounds()
      const pos = fitIntoWorkArea(b, getDisplayInfos())
      if (pos.x !== b.x || pos.y !== b.y) hudWindow.setPosition(pos.x, pos.y)
      if (hudWindow.isMinimized()) hudWindow.restore()
    }
    hudWindow.show()
    hudWindow.focus()
    ultraHover.sync()
    log('second-instance: brought HUD to front;', describeHudWindow())
  })

  app.whenReady().then(async () => {
    app.setName('Claude Usage HUD')
    app.dock?.hide()

    if (SCREENSHOT_MODE) {
      await runScreenshotMode()
      app.quit()
      return
    }

    claudeWebFetcher.setLogCallback(log)
    copilotFetcher.setLogCallback(log)
    grokFetcher.setLogCallback(log)
    agyFetcher.setLogCallback(log)
    codexFetcher.setLogCallback(log)
    copilotFetcher.setStatusChangeCallback((status) => {
      log('copilot login status changed:', status)
    })
    codexFetcher.setStatusChangeCallback((status) => {
      log('codex login status changed:', status)
    })
    let previousCodexPhase = codexFetcher.getAuthState().phase
    codexFetcher.setAuthChangeCallback(state => {
      settingsWindow?.webContents.send('codex-auth-state-changed', state)
      const completed = state.phase === 'complete' && previousCodexPhase !== 'complete'
      previousCodexPhase = state.phase
      if (completed) void doUpdateBeta()
    })

    // 起動時にキャッシュ済み orgUuid を復元
    const initialSettings = loadSettings()
    await initializeModelPricing(app.getPath('userData'), log)
    schedulePricingCatalogRefresh()

    // システム側の launch-at-login 状態を設定ファイルに同期
    const loginItemOpts = process.platform === 'win32' ? { path: process.execPath } : {}
    const systemLaunchAtLogin = app.getLoginItemSettings(loginItemOpts).openAtLogin
    if (systemLaunchAtLogin !== (initialSettings.launchAtLogin ?? false)) {
      initialSettings.launchAtLogin = systemLaunchAtLogin
      saveSettings(initialSettings)
    }
    if (initialSettings.orgUuid) {
      claudeWebFetcher.setInitialOrgUuid(initialSettings.orgUuid)
      log('Restored cached orgUuid:', initialSettings.orgUuid)
    }

    // ログイン状態が変化したら Settings ウィンドウに通知
    claudeWebFetcher.setStatusChangeCallback((status) => {
      log('Login status changed:', status)
      settingsWindow?.webContents.send('login-status-changed', status)
    })

    // orgUuid が発見・変更されたら設定ファイルに保存
    claudeWebFetcher.setOrgUuidChangedCallback((uuid) => {
      log('orgUuid discovered/changed, saving:', uuid)
      const s = loadSettings()
      s.orgUuid = uuid
      saveSettings(s)
    })

    createTray()
    hudWindow = createHudWindow()
    hudWindow.show()
    ultraHover.sync()
    log('startup:', describeHudWindow())
    screen.on('display-added', () => onDisplayChanged('display-added'))
    screen.on('display-removed', () => onDisplayChanged('display-removed'))
    screen.on('display-metrics-changed', (_e, _d, changed) => onDisplayChanged(`metrics-changed:${changed.join(',')}`))
    scheduleUpdates()
    scheduleCcPaceUpdates()
    startLocalApiServer()
    setupAutoUpdater()
  })

  app.on('before-quit', () => {
    if (dragRestoreTimer) { clearTimeout(dragRestoreTimer); dragRestoreTimer = null }
    ultraHover.reset()
    claudeWebFetcher.destroy()
    copilotFetcher.destroy()
    codexFetcher.destroy()
  })

  app.on('window-all-closed', (e) => { e.preventDefault() })
}
