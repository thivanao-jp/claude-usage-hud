import { app } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { createDefaultSettings, mergeLoadedSettings, type Settings } from './settingsMerge'

export { DEFAULT_CREDIT_GAUGE_MAX } from './settingsMerge'
export type { Settings, UltraPosition, ViewMode } from './settingsMerge'

function settingsPath(): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'settings.json')
}

export function loadSettings(): Settings {
  const p = settingsPath()
  if (!existsSync(p)) return createDefaultSettings()
  try {
    return mergeLoadedSettings(JSON.parse(readFileSync(p, 'utf-8')))
  } catch {
    return createDefaultSettings()
  }
}

export function saveSettings(s: Settings): void {
  writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf-8')
}
