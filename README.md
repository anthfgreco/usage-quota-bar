# Usage Quota Bar — Claude Code + Codex

A tiny VS Code status-bar indicator for your Claude Code and Codex subscription quota.

Hover over Codex to see how much weekly quota you can spend per day and which reset credits expire before the next refill.

## Codex Week strip

The hover shows seven local calendar days starting today. A diamond (◆) marks the weekly refill. A circle (○) marks credit expiries. A number inside a circle tells you how many credits expire that day. When both happen on the same day, their markers stack. The list under the strip gives the exact times in order, including deadlines beyond the strip marked **Later**.

For example, at **27% left** with **1d 3h** until refill, the daily budget is **23.5%/day**. If a credit expires at **4:00 PM** and the weekly refill arrives at **5:59 PM**, the hover calls out that **1h 59m** gap. The footer shows the 7-day target and how many percentage points you are above or below it.

The compact status bar shows the remaining quota, time left, pace delta when outside the configured tolerance, and available reset credits (`↺N`).

```text
🟡 Codex  27% (1d) 🧊+11 ↺4
```

Use **Usage Quota Bar: Refresh Now** in the Command Palette for a fresh reading. [Quota calculations and preview history](https://github.com/anthfgreco/usage-quota-bar/blob/main/docs/codex-weekly.md)

## Install

In VS Code: `Ctrl+Shift+P` → `Extensions: Install from VSIX…` → choose the built VSIX.

## Build

With Node 22 or newer, run `npm ci`, `npm test`, then `npm run build:vsix`. The package is written to `usage-quota-bar-<version>.vsix`. The offline fallback, `bash build-vsix.sh`, uses Node and the `zip` command. Both packagers use the shipping file list in `package.json`.

## Requirements

- Claude Code credentials in the normal local location.
- Codex credentials in `~/.codex/auth.json`.

## License

MIT; original project by achromichat.
