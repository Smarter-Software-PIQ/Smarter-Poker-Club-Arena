# Live checks replayed their own writes (alert 371597)

Post-Deploy E2E run 53084455457, client `e17be8f56`, 2027-01-01 03:58Z to 04:54Z.

## What the Supabase request log shows

One `upsert` in `production-mobile-lobby-chrome.spec.ts` reached the database five times, at the retry
delays in `passwordGrantSession.ts` (2, 5, 10 and 15 seconds):

| time (UTC)   | request                                        | answer |
| ------------ | ---------------------------------------------- | ------ |
| 04:10:20.424 | `POST /rest/v1/ca_stats_workspace_preferences` | 201    |
| 04:10:22.465 | same                                           | 200    |
| 04:10:27.515 | same                                           | 200    |
| 04:10:37.569 | same                                           | 200    |
| 04:10:52.645 | same                                           | 200    |

The test was then told `502 empty response body`.

Sign-out was replayed two seconds after it had worked:

| time (UTC)   | request                            | answer |
| ------------ | ---------------------------------- | ------ |
| 04:19:58.925 | `POST /auth/v1/logout?scope=local` | 204    |
| 04:20:00.974 | same                               | 403    |

## Which failures this explains

- **`empty response body` in the job log:** customization realtime, gameplay customization, Daily
  Missions, stats workspace (Chromium and WebKit).
- **`AuthSessionMissingError` in `signOut`:** the live tournament table check. The regression test
  reproduces this error on the old code.
- **Not confirmed:** the club-news proof. It uses the same client and signs out at the end, but its log
  prints only the outer error.
- **Separate cause, also fixed here:** tournament favorites. It scrolled the game into view and then
  required the heading above it to be on screen. In Chromium at 393x660, with the game at the top edge,
  the heading stays off screen with the old order and is visible with the new one.
- **Not fixed here:** the cashier check (#15592).

## Regression test on the old and new code

`npx vitest run tests/e2e-password-grant-survives-html-gateway-blips.law.test.ts`

- Helpers from `main` at `b621f3a48`: 9 failed, 9 passed.
- With the fix: 18 passed.
