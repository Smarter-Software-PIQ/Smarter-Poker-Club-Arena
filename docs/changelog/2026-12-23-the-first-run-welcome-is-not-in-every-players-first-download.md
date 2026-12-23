# The First-Run Welcome Is Not In Every Player's First Download (2026-12-23)

**What was wrong.** Main's first download reached 321kB gzipped against the
320kB limit (`scripts/ci/bundle-size.mjs`), so Production Build fails for any
pull request that builds on it.

**Why.** Each pull request is measured on its own merge with main at the time it
ran. Several that each fit landed one after another and together crossed the
line. No single one of them was over.

**The fix.** `ClubArenaWelcomeModal` (the entry acknowledgement a player accepts
once) was a static import of the app shell, so its console and styles were
downloaded by every player before first paint. The decision now lives in
`useClubArenaWelcome.ts` and stays in the shell; the popup loads on demand, the
same split `useCompleteProfile` already uses. Its wording, order and look are
unchanged. The limit is unchanged.

**Guard.** `tests/first-run-asks-one-thing-at-a-time.law.test.ts` refuses a
static import of any first-run popup in `AppLayout.tsx`.
