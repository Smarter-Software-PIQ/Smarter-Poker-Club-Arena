# 2026-12-21: the chip offer refusals and the cashier bulk cancel are World Hub code; three fast polls back off on error

Follow-up to `2026-12-20-client-request-pace.md`. Two findings were handed to
the Club Arena client; both turned out to live in the World Hub repository.
The third item (three fast Supabase polls) is Club Arena code and is fixed
here.

## 1. 119 refusals on a Club Arena read route (2026-12-21 04:23 UTC)

World Hub's refusal record replaces any path part of 20 or more characters
with `:id` (`src/lib/rateLimitRefusals.mjs`, `refusalRoute`), so the record
showed `/api/club-arena/:id` with the 120 read cap.

| route under `/api/club-arena/` with a name of 20+ characters | cap | callers in Club Arena `src/**` |
| --- | --- | --- |
| `my-pending-chip-offer` (21) | 120 read (`LIMITS.read`) | none |
| `smart-recommendations` (21) | 60 (`RateLimiter.js`) | none |
| `join-request-decision` (21) | 30 write | `clubArenaApi` per click |
| `update-table-settings` (21) | 30 write | per click |
| `marketplace-purchase` (20) | 10 | per click |

Only `my-pending-chip-offer` has the 120 cap, and the Club Arena client never
calls it (worst case from this client: 0 a minute). Its one caller is World
Hub's `src/components/seo/KingsClubOfferBanner.jsx`, mounted on every World
Hub page by `pages/_app.js`.

Cause: the banner asked the route again on every `storage` event. A browser
sends that event to every OTHER document of the site each time any key of
localStorage changes. Club Arena is the same site, and the "+" tab
(`src/components/table/HubFrame.tsx`) shows a World Hub page inside the Club
Arena tab, so every key a table, the messenger dock or any other World Hub
tab saves made each open World Hub page ask once. A page saving state four
times a second is 240 asks a minute against 120; the refused answers changed
nothing and the next write asked again.

How it got in: the listener was added so a sign-in or sign-out in another tab
would update the banner (`smarter-poker-auth`), without a filter on the key.

Fix (World Hub branch `fix/chip-offer-banner-read-and-cashier-bulk-pace`): the
banner reacts only to the sign-in keys and reads through one shared reader:
one request per account per 30 seconds per page, callers in flight share one
request, and nothing is asked inside a refused window (Retry-After). Nothing
in the Club Arena client needed to change for this.

## 2. Operator bulk cashout cancel

The bulk action is World Hub's Stable Admin Cashier
(`src/components/horses/CashierPanel.jsx`), not a Club Arena file. The Club
Arena client decides cashouts one at a time through its own services
(`CashoutService.ts`, `CashoutOperation.ts`) and never posts to
`/api/club-arena/approve-cashout`.

Fixed on the same World Hub branch: one request at a time, at most 12 per
minute window against the cap of 20, true progress ("Cancelled 12 Of 30"),
stops at the first request the server does not confirm, an unknown outcome is
reported as Could Not Confirm and is never sent again by the run. The route is
idempotent per cashout decision: the panel keeps one operation id per
(operator, club, cashout, action, note) in localStorage and sends it as
`X-Idempotency-Key`, and the route answers a repeat from the stored receipt
(`lookupCashoutReceipt`) before any chip moves.

## 3. Three fast polls retried an error at the same pace (fixed here)

| read | pace when answered (unchanged) | after an error, before | after an error, now |
| --- | --- | --- | --- |
| `pages/DiamondCrashPage.tsx` `fn_crash_settle` | 320 ms (2 s in a break) | 320 ms, plus one receipt read and one error report per failure | 640 ms, 1.28 s, 2.56 s, then 5 s |
| `services/queuedCashoutWatcher.ts` `table_seats` read | 1 s for 90 s, then 3 s | same pace | 2 s, 4 s, 8 s, then 15 s |
| `pages/TablePage.tsx` chest offer `fn_mystery_bounty_offer` | 700 ms, 20 tries | 700 ms | 1.4 s, 2.8 s, then 5 s; still 20 tries at most |

What a person would have seen: nothing directly. During a database refusal or
timeout each open Crash round asked about three times a second (and sent the
same number of error reports), which adds load exactly when the database is
least able to take it.

How it got in: each loop scheduled its next ask in one place, after the
`try/catch`, so success and failure shared one delay.

Fix: `src/lib/errorBackoff.ts` (`errorRetryDelayMs`). Each loop counts
consecutive failed asks, doubles the wait per failure up to a ceiling and
returns to its own pace on the first answer. What is sent is unchanged in all
three; "not yet" from the chest offer is an answer, not an error. An automatic
cash-out in Crash is honoured by the server whatever the page does, so a
slower retry cannot cost an exit.

Pinned by `tests/a-fast-poll-backs-off-on-error.law.test.ts`.
