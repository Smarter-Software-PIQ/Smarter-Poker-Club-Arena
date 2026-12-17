# A Superseded Re-Check Is Told The Release It Runs Against

**What broke.** Post-Deploy E2E run 50136677814 (the 1:00 PM CST cutover, engine `927a9905`) reported "Reproduced on
the release production now serves (cc6179b5), not version skew: only an awarded hero celebrates a published showdown,
including chops". Nothing had reproduced. A client publish moved production from `8dfd2a73` to `cc6179b5` mid-run; the
re-check took the specs from `cc6179b5` but ran them with `LIVE_SHA` still set to `8dfd2a73`. That spec reads
build-info.json first, so it failed on the version it was told to expect, before any product assertion ran. Every
publish overlap with that test ended the same way (also run 49921658218 and run 50096159648).

**The fix.** `recheckEnv()` in `scripts/ci/recheck-superseded-failures.mjs` sets every client release variable the caller
passed (`LIVE_SHA`, `DOWNLINE_JOURNEY_SHA`, `EXPECTED_CLIENT_SHA`) to the live release for the re-run. The engine release
is never touched, and a test that really fails there still exits 4 and stays red.

**What stops it coming back.** `tests/a-superseded-failure-is-rechecked-at-the-live-release.law.test.ts` runs the whole
script against a throwaway repository with a spec that passes only when told the live release (fails on the old script),
proves a real defect still stays red, and fails when a spec under `tests/e2e` reads a client release variable the re-run
does not move.

**Also in this change.** The 393px WebKit step of `gameplay-customization-runtime.spec.ts` asked for the hands-owed count
with the default 5 seconds immediately after navigating, before the table had mounted. It now waits for the table on the
same 30 seconds the writer and reader pages of that test already get, then checks the cover and the count. No assertion
was removed. The slow mount is inferred from the log (the count's whole parent was not found); the failure screenshots
could not be read from this session.
