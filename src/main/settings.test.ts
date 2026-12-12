import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const dir = vi.hoisted(() => `/tmp/hud-settings-${process.pid}`)

vi.mock('electron', () => ({
  app: { getPath: () => dir },
}))

import { loadSettings, mergeSavedSettings, peekHoverControl, saveSettings } from './settings'

beforeAll(() => {
  mkdirSync(dir, { recursive: true })
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('ultra hover-hide setting defaults', () => {
  it('is ON when nothing has been saved', () => {
    rmSync(join(dir, 'settings.json'), { force: true })
    expect(loadSettings().window.ultraHoverHide).toBe(true)
    expect(loadSettings().window.clickThrough).toBe(true)
  })

  it('is ON for an existing settings file that does not have the key yet', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      viewMode: 'ultra',
      window: { opacity: 70, alwaysOnTop: false, clickThrough: false },
    }))
    const loaded = loadSettings()
    expect(loaded.window.ultraHoverHide).toBe(true)
    expect(loaded.window.opacity).toBe(70)
    expect(loaded.window.alwaysOnTop).toBe(false)
    expect(loaded.window.clickThrough).toBe(false)
    expect(loaded.viewMode).toBe('ultra')
  })

  it('keeps an explicit false', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      window: { opacity: 90, alwaysOnTop: true, ultraHoverHide: false },
    }))
    expect(loadSettings().window.ultraHoverHide).toBe(false)
  })

  it('round-trips false through saveSettings', () => {
    const settings = loadSettings()
    settings.window.ultraHoverHide = false
    saveSettings(settings)
    expect(loadSettings().window.ultraHoverHide).toBe(false)
    settings.window.ultraHoverHide = true
    saveSettings(settings)
    expect(loadSettings().window.ultraHoverHide).toBe(true)
  })

  it('fills the key when merge is given a partial window', () => {
    expect(mergeSavedSettings(null).window.ultraHoverHide).toBe(true)
    expect(mergeSavedSettings({ window: { opacity: 40 } }).window.ultraHoverHide).toBe(true)
    expect(mergeSavedSettings({ window: { ultraHoverHide: false } }).window.ultraHoverHide).toBe(false)
    expect(mergeSavedSettings({ window: { opacity: 40 } }).window.opacity).toBe(40)
  })

  it('updates the in-memory hover snapshot when settings are saved', () => {
    const settings = loadSettings()
    settings.viewMode = 'ultra'
    settings.window.opacity = 55
    settings.window.ultraHoverHide = false
    saveSettings(settings)
    expect(peekHoverControl()).toMatchObject({
      viewMode: 'ultra',
      opacityPercent: 55,
      ultraHoverHide: false,
    })
    settings.window.ultraHoverHide = true
    saveSettings(settings)
  })
})
