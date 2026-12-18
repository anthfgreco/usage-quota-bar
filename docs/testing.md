# Testing the quota bar

Run `npm test` for the offline suite. Run `node --test test/lib.test.js` for quota presentation or `node --test test/extension.test.js` for VS Code activation, polling and credentials.

## Choosing a test

Start with the regression a user or service would notice. Pick the smallest boundary that can observe it.

- Use fixed readings and expected values calculated from the example for quota math, timeline dates and pace. Cover local midnight and a daylight-saving transition when changing calendar behavior.
- Use the extension's public activation and refresh command for settings, overlapping polls, account changes and credential persistence. Keep HTTPS, `agy` CLI, and VS Code offline and keep credentials in a unique temporary home.
- Count writes to the native tooltip when testing hover stability. An identical reassignment can dismiss an open hover. For screen-reader behavior, check the accessible label the status item actually exposes.
- When a visual change affects marker alignment, verify the hover in a VS Code sandbox. The original designs under `docs/previews/` provide examples for both themes.

During review, remove duplicate coverage, checks for retired behavior, assertions derived from the implementation, and checks that only verify a mock or a private helper call. When an internal change breaks a test, identify the observable regression before updating its expectation. Keep a production export only when production code uses it.
