# Claude Usage HUD

> 🇯🇵 [日本語版はこちら](README.ja.md)

A lightweight desktop HUD that keeps your Claude usage visible at all times — in the menu bar and as a floating window.

> **Requires a claude.ai account (Pro / Max recommended)**

---

## Screenshots

<table>
<tr>
<td align="center" width="50%">
<img src="docs/screenshots/en/compact.png" width="280" alt="Compact View"><br>
<sub><b>Compact View</b> — always-on-top usage bars</sub>
</td>
<td align="center" width="50%">
<img src="docs/screenshots/en/ultra.png" width="280" alt="Ultra Compact View"><br>
<sub><b>Ultra Compact</b> — minimal menu-bar-corner strip</sub>
</td>
</tr>
<tr>
<td align="center" width="50%">
<img src="docs/screenshots/en/detail.png" width="280" alt="Detail View"><br>
<sub><b>Detail View</b> — full usage cards + history chart</sub>
</td>
<td align="center" width="50%">
<img src="docs/screenshots/en/settings.png" width="280" alt="Settings">
<br>
<sub><b>Settings</b> — providers, tray display, alerts</sub>
</td>
</tr>
</table>

---

## Features

### Compact View
Always-on-top floating window showing usage bars at a glance.

- **5H** — 5-hour rolling window
- **7D** — 7-day window (claude.ai / Mobile)
- **OA** — 7-day OAuth Apps window (Claude Code, Cursor, Windsurf, etc.)
- **Opus** — 7-day Opus window
- **EX** — Extra usage (monthly add-on credits, when enabled)
- **Codex** — Current Codex rate-limit windows from the official Codex CLI (when enabled)
- **Fuel / range** — Claude Code shows approximate `$/min` using model-specific pricing; Codex shows quota `%/min` and estimated time to its primary limit
- **β** — Optional GitHub Copilot usage, and on macOS Gemini (Antigravity CLI reports) and Grok (imported from the official usage display)

### Detail View
Expanded view with full usage cards, reset times, and a usage history chart.

### Menu Bar / Tray
Live usage percentages always visible in the macOS menu bar or Windows system tray.

### Appearance
- **Dark / Light / Auto** theme (follows system setting when set to Auto)
- Adjustable window opacity and always-on-top toggle

### Alerts
OS notifications when any usage window exceeds a configurable threshold.

### Provider integrations
Optional support for usage data from other AI services:

- **OpenAI Codex** — Current rate-limit usage from the official Codex CLI App Server. Window names follow the limits returned for your plan (for example, 15m, 5h, or 7d). Requires the Codex CLI to be installed and logged in with ChatGPT.
- **GitHub Copilot** — Monthly premium request usage, fetched via `gh auth token` (GitHub CLI must be installed and authenticated)

Enable each provider individually in **Settings → β Providers**. When data is unavailable, the card shows "Data unavailable" without affecting the rest of the app.

> Codex uses its documented App Server API. GitHub Copilot remains an experimental integration that uses CLI-derived data.

#### Gemini (Antigravity CLI) beta (macOS, Python 3)

Under **Gemini (Antigravity)** in Settings, check "Show Gemini in the HUD", copy the displayed JSON and save the HUD settings. To try it for one interactive session, save the JSON in a separate file and run `agy --settings /path/to/hud-session.json`. For persistent use, merge the displayed `statusLine` entry into the official CLI settings (`~/.gemini/antigravity-cli/settings.json`). [Official status line documentation](https://antigravity.google/docs/cli/statusline/)

Open `/usage` in the official CLI. Compact, Ultra and Detail then show the percent used of the Gemini five-hour and weekly buckets. The separate Claude / GPT bucket that Antigravity also reports is not shown. Settings and Detail show when the CLI last reported. After ten minutes without a report the rows say "expired"; before the first report they say "No data yet". Old numbers are not shown. The bundled script saves only the receipt time and quota measurements locally.

#### Grok beta (macOS)

xAI offers no official way for other apps to read a Grok plan's usage, so the HUD only shows a value you import from the official usage display (Grok Build `/usage`, or Settings → Usage on grok.com). Under **Grok** in Settings, check "Show Grok in the HUD", click the import box and press ⌘V. Both a screenshot (⌃⇧⌘4 around the weekly card) and copied text work; you can also choose a PNG or JPEG.

A value is imported only when both the weekly total and the reset time are readable. Per-product rows alone (Grok Build, Cursor, ...) or several competing percentages are rejected. Images are read on this Mac with Tesseract (Homebrew; Japanese and English data are bundled), six times at different scales and layouts, and accepted only when all successful reads agree. Images and recognised text are not stored; only the percent used, the reset time and the import time are. The row says "expired" after the reset time and "No data yet" before the first import.

### Multilingual
English and Japanese, with automatic OS language detection.

---

## Requirements

- macOS 10.12+ or Windows 10+
- A [claude.ai](https://claude.ai) account

---

## Installation

### macOS

1. Download the latest `.dmg` from [Releases](https://github.com/thivanao-jp/claude-usage-hud/releases)
   - `arm64.dmg` — Apple Silicon (M1/M2/M3/M4)
   - `.dmg` (no suffix) — Intel Mac
2. Open the `.dmg` and drag **Claude Usage HUD** to Applications
3. Launch normally — the app is notarized and Gatekeeper-approved

### Windows

1. Download the latest `.exe` installer from [Releases](https://github.com/thivanao-jp/claude-usage-hud/releases)
2. Run the installer — it installs per-user with no admin rights required
3. A portable `.exe` is also available if you prefer not to install

---

## Getting Started

1. Launch the app — a **Claude Usage HUD** icon appears in the menu bar / system tray
2. Click the icon → right-click → **Settings**
3. In the **Claude.ai Session** section, click **Login to Claude.ai**
4. Log in to your claude.ai account in the window that appears (it closes automatically after login)
5. Usage data starts loading within a few seconds

---

## Settings

| Section | Options |
|---|---|
| **Claude.ai Session** | Login / re-login |
| **Appearance** | Theme: Auto / Dark / Light |
| **Language** | Auto (OS) / English / 日本語 |
| **Menu Bar Display** | Toggle which windows appear in the tray label |
| **Update Interval** | 1 / 5 / 10 / 30 minutes |
| **Floating Window** | Always on top, opacity |
| **Alerts** | Notification threshold (%) per usage window |
| **OpenAI Codex** | Enable official Codex usage tracking and configure its tray/alert windows |
| **β Providers** | Enable GitHub Copilot, Gemini (Antigravity CLI) and Grok (macOS) individually |

---

## How It Works

Claude Usage HUD uses a hidden Electron `BrowserWindow` that maintains your claude.ai session (via `persist:claude-ai` partition). It fetches usage data from claude.ai's internal API at your configured interval — no OAuth tokens or API keys required. Your session persists across app restarts.

---

## Local API Server (Claude Code Integration)

When running, Claude Usage HUD exposes a minimal HTTP server on **`http://127.0.0.1:49485`** (localhost only). This lets external tools — including Claude Code skills — read live usage data without requiring an OAuth token or browser session.

### Endpoint

```
GET http://127.0.0.1:49485/usage
```

**Response** (JSON):

```json
{
  "schema_version": 2,
  "generated_at": "2026-08-26T04:51:40.000Z",
  "five_hour": {
    "utilization": 43,
    "resets_at": "2026-04-17T08:00:00.000Z"
  },
  "seven_day": {
    "utilization": 12,
    "resets_at": "2026-04-21T00:00:00.000Z"
  },
  "extra_usage": null,
  "last_updated": "2026-08-26T04:51:38.831Z",
  "providers": {
    "claude": { "pace": { "provider": "claude", "source": "claude-code-jsonl" } },
    "codex": { "pace": { "provider": "codex", "source": "codex-rate-limit-delta" } }
  },
  "claude_code_pace": { "provider": "claude", "source": "claude-code-jsonl" },
  "cc_pace": { "provider": "claude", "source": "claude-code-jsonl" }
}
```

| Field | Description |
|---|---|
| `five_hour` | 5-hour burst window — `utilization` (%) and `resets_at` (ISO 8601 UTC) |
| `seven_day` | 7-day rolling window |
| `extra_usage` | Monthly add-on credits, or `null` if not enabled |
| `last_updated` | Timestamp of the last successful data fetch |
| `providers` | Provider-scoped v2 representation. Claude and Codex pace values cannot be confused by field name. |
| `claude_code_pace` | Claude Code JSONL-based fuel/range. Includes pricing catalog metadata and any fallback/unpriced model IDs. |
| `cc_pace` | Backward-compatible alias of `claude_code_pace`; it is never a Codex estimate. |

The bundled Claude pricing catalog is checked against the repository copy at startup and cached after strict data validation. Pricing-only updates therefore do not require an app release. Advanced users can place a schema-compatible `modelPricing.override.json` in the app user-data directory; the override is applied last.

Returns the last successfully fetched values. Returns `null` for any window that has not been fetched yet.

### Using with Claude Code's `rate-limit-guard` skill

The [`examples/claude-code/`](examples/claude-code/) directory contains a ready-to-use [Claude Code](https://claude.ai/code) skill that automatically pauses long-running tasks before hitting the 5-hour rate limit, then resumes when the window resets.

**Setup** (one-time):

```bash
# Copy the helper script and skill definition into your Claude Code user directory
cp examples/claude-code/check_usage.py ~/.claude/scripts/check_usage.py
cp examples/claude-code/rate-limit-guard.md ~/.claude/skills/rate-limit-guard.md
```

**Skill usage**:

```
/rate-limit-guard              # check at default 90% threshold
/rate-limit-guard threshold=80 # custom threshold
```

When the 5-hour utilization exceeds the threshold, the skill calls `ScheduleWakeup` with a delay calculated from `resets_at`, pausing all work until the window resets. If Claude Usage HUD is not running, the skill logs a warning and continues without guarding.

---

## API Response Structure

> **Last verified: 2026-04-17**

Usage data is fetched from `https://claude.ai/api/organizations/{orgUuid}/usage`.

### Known response fields

| Field | Type | Description |
|---|---|---|
| `five_hour` | `UsageEntry \| null` | 5-hour rolling burst window |
| `seven_day` | `UsageEntry \| null` | 7-day window (claude.ai / Mobile) |
| `seven_day_oauth_apps` | `UsageEntry \| null` | 7-day window for OAuth apps (Claude Code, Cursor, etc.) |
| `seven_day_opus` | `UsageEntry \| null` | 7-day Opus-specific limit |
| `seven_day_sonnet` | `UsageEntry \| null` | 7-day Sonnet-specific limit (Team Premium) |
| `seven_day_cowork` | `UsageEntry \| null` | 7-day Cowork limit (plan-specific, observed as null) |
| `seven_day_omelette` | `UsageEntry \| null` | 7-day "Omelette" limit (internal codename, observed with `utilization: 0`) |
| `iguana_necktie` | unknown | Internal flag, always null — not tracked |
| `omelette_promotional` | unknown | Internal promotional flag, always null — not tracked |
| `extra_usage` | `ExtraUsage \| null` | Monthly add-on credits (Pro+ plans) |

`UsageEntry`:
```json
{ "utilization": 43, "resets_at": "2026-04-17T03:00:00+00:00" }
```

`ExtraUsage`:
```json
{
  "is_enabled": true,
  "monthly_limit": 5000,
  "used_credits": 123,
  "utilization": 2.46,
  "currency": "USD"
}
```

> **Note on internal codenames**: Anthropic uses internal codenames for some fields (e.g. `omelette`, `iguana_necktie`). These may be renamed, removed, or replaced without notice. The app handles unknown/missing fields gracefully — they simply appear as null and are hidden from the UI.

### Rate limiting

The official OAuth usage endpoint (`api.anthropic.com/api/oauth/usage`) returns persistent HTTP 429 for most users. This app avoids that by using the claude.ai web session instead.

---

## Adding a New Usage Field

When Anthropic adds a new usage field to the API response (e.g. a new model or plan tier), you can add it in these steps:

### 1. Add the field to `src/renderer/src/fieldDefs.ts` (and `src/main/fieldDefs.ts`)

```typescript
{
  key: 'seven_day_newmodel',
  shortLabel: 'New',
  labelEn: '7-Day (New Model)',
  labelJa: '7日間 (新モデル)',
  descEn: 'New Model weekly limit',
  descJa: '新モデル週次制限',
  alertLabelEn: '7-Day New',
  alertLabelJa: '7日間 新',
  showLabelEn: '7-Day New Model',
  showLabelJa: '7日間 新モデル',
  color: '#aabbcc',
  periodMs: 7 * DAY,
},
```

### 2. Add the field to `UsageData` in `src/main/claudeApi.ts` and `src/renderer/src/types.ts`

```typescript
seven_day_newmodel: UsageEntry | null
```

### 3. Add the field to `mapUsage()` in `src/main/claudeWebFetcher.ts`

```typescript
seven_day_newmodel: entry(src, 'seven_day_newmodel'),
```

### 4. Add the DB column in `src/main/db.ts`

Add to `CREATE TABLE` and add an `ALTER TABLE` migration block (follow the pattern of `seven_day_sonnet`).

That's it. The UI (compact/detail/settings/alerts/tray) updates automatically via `WEEKLY_FIELD_DEFS` iteration. Fields that return null from the API are automatically hidden from settings toggles and alert thresholds.

---

## Development

### Prerequisites

- Node.js 20+
- npm

### Setup

```bash
git clone https://github.com/thivanao-jp/claude-usage-hud.git
cd claude-usage-hud
npm install
```

### Run in dev mode

```bash
npm run dev
```

### Build

```bash
# Production build (renderer + main)
npm run build

# macOS distributable (.dmg + .zip for arm64 and x64)
npm run dist:mac

# Windows distributable (.exe installer + portable)
npm run dist:win
```

Build output goes to `dist/`.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Electron 30 |
| Renderer | React 18 + TypeScript |
| Build tool | electron-vite |
| Styling | Inline styles with ThemeContext |
| Database | better-sqlite3 (usage history) |
| Charts | Recharts |

---

## CI / CD

GitHub Actions automatically builds macOS and Windows distributables on every version tag and publishes a GitHub Release.

```bash
git tag v1.0.0
git push origin v1.0.0
```

See [`.github/workflows/build.yml`](.github/workflows/build.yml) for details.

---

## License

MIT
