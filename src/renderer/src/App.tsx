import { useEffect, useState } from 'react'
import { DetailView } from './components/DetailView'
import { CompactView } from './components/CompactView'
import { UltraCompactView } from './components/UltraCompactView'
import { SettingsView } from './components/SettingsView'
import { UsageData, ProfileData, Settings, ViewMode, BetaProvidersData, CcPaceData } from './types'
import { DEFAULT_CREDIT_GAUGE_MAX } from './codexCredits'
import { LangContext } from './LangContext'
import { ThemeContext } from './ThemeContext'
import { resolveLang } from './i18n'
import { ThemeTokens, ThemeSetting, resolveTheme } from './theme'

const defaultSettings: Settings = {
  token: '',
  launchAtLogin: false,
  autoUpdate: true,
  updateIntervalMinutes: 10,
  viewMode: 'compact',
  language: 'auto',
  theme: 'auto',
  tray: { show5h: true, show7d: true, showOauth: false, showOpus: false, showSonnet: false, showExtra: false, showFields: {}, showCodexPrimary: true, showCodexSecondary: true, showCodexCredits: true },
  window: { opacity: 90, alwaysOnTop: true },
  alerts: {},
  pace: { workHoursOnly: false, workDayStart: 5, workDayEnd: 22, excludeWeekends: true },
  codex: { enabled: false, creditGaugeMax: DEFAULT_CREDIT_GAUGE_MAX },
}

function useResolvedTheme(themeSetting: ThemeSetting): ThemeTokens {
  const [tokens, setTokens] = useState(() => resolveTheme(themeSetting))

  useEffect(() => {
    setTokens(resolveTheme(themeSetting))
    if (themeSetting !== 'auto') return

    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = () => setTokens(resolveTheme('auto'))
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [themeSetting])

  return tokens
}

function HudApp() {
  const [usage, setUsage] = useState<UsageData | null>(null)
  const [profile, setProfile] = useState<ProfileData | null>(null)
  const [settings, setSettings] = useState<Settings>(defaultSettings)
  const [mode, setMode] = useState<ViewMode>('compact')
  const [lastSuccessAt, setLastSuccessAt] = useState<Date | null>(null)
  const [isStale, setIsStale] = useState(false)
  const [beta, setBeta] = useState<BetaProvidersData>({ copilot: null, codex: null })
  const [ccPace, setCcPace] = useState<CcPaceData>({
    provider: 'claude', source: 'claude-code-jsonl', available: false,
    paceTokensInBlock: null, burnRatePerMin: null, burnRateCostPerMin: null,
    minutesToLimit: null, minutesToReset: null, estimatedLimitTokens: null,
    estimatedLimitUsd: null, calibratedNow: false, sampleCount: 0,
    pricingCatalog: { source: 'bundled', updatedAt: '', reference: '' },
    pricingFallbackModels: [], unpricedModels: [],
  })

  useEffect(() => {
    window.api.getUsage().then(({ usage, profile }) => {
      if (usage) setUsage(usage)
      if (profile) setProfile(profile)
    })
    window.api.getSettings().then(s => {
      setSettings(s)
      setMode(s.viewMode ?? 'compact')
    })
    window.api.getBetaData().then(setBeta).catch(() => {})
    window.api.getCcPaceData().then(setCcPace).catch(() => {})

    const unsubUsage = window.api.onUsageUpdate(({ usage, profile, lastSuccessAt, isStale, beta, ccPace }) => {
      setUsage(usage)
      setProfile(profile)
      setIsStale(isStale)
      if (lastSuccessAt) setLastSuccessAt(new Date(lastSuccessAt))
      if (beta) setBeta(beta)
      if (ccPace) setCcPace(ccPace)
    })
    const unsubMode = window.api.onModeChanged(m => setMode(m as ViewMode))
    const unsubSettings = window.api.onSettingsChanged(s => setSettings(s as Settings))

    return () => { unsubUsage(); unsubMode(); unsubSettings() }
  }, [])

  function switchMode(m: ViewMode) {
    setMode(m)
    window.api.setViewMode(m)
  }

  if (mode === 'ultra') {
    return (
      <UltraCompactView
        usage={usage}
        settings={settings}
        beta={beta}
        isStale={isStale}
        ccPace={ccPace}
      />
    )
  }

  if (mode === 'compact') {
    return (
      <CompactView
        usage={usage}
        settings={settings}
        beta={beta}
        lastSuccessAt={lastSuccessAt}
        isStale={isStale}
        ccPace={ccPace}
        onRefresh={() => window.api.refresh()}
        onSwitchToDetail={() => switchMode('detail')}
      />
    )
  }

  return (
    <DetailView
      usage={usage}
      profile={profile}
      settings={settings}
      lastSuccessAt={lastSuccessAt}
      isStale={isStale}
      ccPace={ccPace}
      onRefresh={() => window.api.refresh()}
      onSwitchToCompact={() => switchMode('compact')}
    />
  )
}

export default function App() {
  // 「#/settings?section=...」で特定の節を開く場合も設定画面として扱う
  const isSettings = window.location.hash.startsWith('#/settings')
  const [settings, setSettings] = useState<Settings>(defaultSettings)

  useEffect(() => {
    window.api.getSettings().then(setSettings)
    const unsub = window.api.onSettingsChanged(s => setSettings(s as Settings))
    return unsub
  }, [])

  const lang = resolveLang(settings.language ?? 'auto')
  const theme = useResolvedTheme(settings.theme ?? 'auto')

  if (isSettings) {
    return (
      <LangContext.Provider value={lang}>
        <ThemeContext.Provider value={theme}>
          <SettingsView onSettingsChange={setSettings} />
        </ThemeContext.Provider>
      </LangContext.Provider>
    )
  }

  return (
    <LangContext.Provider value={lang}>
      <ThemeContext.Provider value={theme}>
        <HudApp />
      </ThemeContext.Provider>
    </LangContext.Provider>
  )
}
