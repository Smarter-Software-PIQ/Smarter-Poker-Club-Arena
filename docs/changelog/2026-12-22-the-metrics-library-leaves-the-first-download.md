# The metrics library leaves the first download (2026-12-22)

`main` sat at 320kB against its 320kB first-download gate, and two unrelated
merges took it to 321kB (320.63 measured), so the Production Build failed on
open client pull requests that had added nothing.

`src/core/WebVitals.ts` imported `web-vitals` statically, and its only reader is
the development console, so every player downloaded it for nothing. It now loads
in development only: 318.44kB measured on the same tree. The limit is unchanged.

`tests/unit/entryBundleStaysLean.test.ts` refuses a static import of it.
