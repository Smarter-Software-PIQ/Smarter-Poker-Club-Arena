# Evidence: every live check names its causes (alert row 371597)

**Production, Post-Deploy E2E 53123178513, job 164512759198:** the only line printed for the club-news proof was
`AggregateError: Published club-news proof or isolated cleanup failed.`

**The widened rule on main's checks (before)**

```
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
+   "tests/e2e/production-mobile-lobby-chrome.spec.ts:694 'Cold return and preference restoration failed'",
+   "tests/e2e/production-mobile-lobby-chrome.spec.ts:2067 'Favorite Journey And Cleanup Failed'",
+   "tests/e2e/production-mobile-lobby-chrome.spec.ts:2361 'Preference setup and evidence attachment failed.'",
+   "tests/e2e/production-notifications.spec.ts:637 'Published club-news proof or isolated cleanup failed.'",
+   "tests/e2e/support/lobbyPreferenceProof.ts:392 'Lobby preference restoration and document cleanup failed'",
+   "tests/e2e/support/missionReloadObservation.ts:147 'Daily Missions cleanup failed; the original journey failure is retained.'",
+   "tests/e2e/support/reservedPresenceTransport.ts:156 'Reserved Presence teardown failed.'",
+   "tests/e2e/support/temporaryCustomizationAccount.ts:550 `Temporary account setup failed and cleanup was incomplete for ${userId}.`",
      Tests  1 failed | 12 passed (13)
```

**With this change (after):** 23 related test files, 1,064 tests passed. Playwright loads the three changed specs.

**Not run here:** the live checks. They need the production test account.
