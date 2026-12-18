# Usage Quota Bar — Antigravity + Claude Code + Codex

A tiny VS Code status-bar indicator for your Antigravity, Claude Code, and Codex subscription quota.

Hover over Antigravity or Codex to see how much weekly quota you can spend per day, the seven-day refill strip, and (for Codex) which reset credits expire before the next refill.

## Week strip

The hover shows seven local calendar days starting today. A diamond (◆) marks the weekly refill. On Codex, circles (○) mark expiring reset credits, with a number inside when multiple credits share a day and stacked markers on refill day. On Antigravity, the header pairs your daily budget with the active 5-hour rolling window. The list under the strip gives the exact times in order, including deadlines beyond the strip marked **Later**.

For example, at **27% left** with **1d 3h** until refill, the daily budget is **23.5%/day**. If a credit expires at **4:00 PM** and the weekly refill arrives at **5:59 PM**, the hover calls out that **1h 59m** gap. The footer shows the target remaining percentage and how many percentage points you are above or below pace, followed by quick **Refresh · Settings** links.

The compact status bar shows the remaining quota, time left, pace delta when outside the configured tolerance, a quiet 5-hour indicator when scarce or burning fast, and available Codex reset credits (`↺N`).

```text
🟢 Antigravity  96% (6d)
🟡 Codex  27% (1d) 🧊+11 ↺4
```

Use **Usage Quota Bar: Refresh Now** or **Usage Quota Bar: Open Settings** in the Command Palette (or the links in the hover) to force a fresh reading or adjust settings. [Quota calculations and preview history](https://github.com/anthfgreco/usage-quota-bar/blob/main/docs/codex-weekly.md)

## Install

In VS Code: `Ctrl+Shift+P` → `Extensions: Install from VSIX…` → choose the built VSIX.

## Build

With Node 22 or newer, run `npm ci`, `npm test`, then `npm run build:vsix`. The package is written to `usage-quota-bar-<version>.vsix`. The offline fallback, `bash build-vsix.sh`, uses Node and the `zip` command. Both packagers use the shipping file list in `package.json`.

## Requirements

- Antigravity CLI (`agy` v1.5.22+) installed and signed in (automatically shares credentials with the Antigravity App via your OS keyring; optionally configure `usageQuotaBar.agyPath`).
- Claude Code credentials in the normal local location.
- Codex credentials in `~/.codex/auth.json`.
