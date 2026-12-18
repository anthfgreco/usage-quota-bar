# Usage Quota Bar

- `extension.js` owns all VS Code, filesystem, CLI and network access, polling and credit caching. Read credentials locally from `~/.claude/.credentials.json` (macOS Keychain fallback) and `~/.codex/auth.json`, and read Antigravity quota via `agy usage --json`. Never embed secrets.
- Plain Node only: `quota.js` parses provider readings, `lib.js` builds status text and accessible labels and gates hover writes, `weekly.js` draws the Week strip and orders deadlines. Zero runtime dependencies.
- Reassigning a tooltip can dismiss an open hover (vscode#128887). Compare displayed content before assignment and derive countdowns from readings. Test native write counts and marker alignment. [Testing guide](docs/testing.md)
- `npm test` runs all offline suites. `node --test test/<name>.test.js` runs one.
- **Visual check (Windows):** `.\dev\sandbox.ps1` builds a temporary VSIX and opens it with fixture data. Hover **Codex**: one credit expires 1h 59m before refill, two share Monday’s ring, one appears under **Later**.
- **Release:** `npm run build:vsix` or `bash build-vsix.sh`. Both ship `package.json#files`. After moving runtime modules, launch the packaged hover to catch missing imports.
