# Client errors (ClientErrorSpike)

Players' browsers report errors to a first-party sink. Sentry is retired and must not be re-added.

## Where the data is

- `public.client_error_events`: one row per reported error, or per sampled run of identical errors (`occurrences`). Written only by `public.fn_report_client_errors` (signed-in players; `user_id` is `auth.uid()`). Messages, stacks and context are PII-scrubbed and size-capped. Kept 14 days by the `client-error-events-prune` pg_cron job (`:16` every hour, 20,000 rows a run).
- `public.client_error_rates_10m`: reports, occurrences and distinct players per code per 10 minutes, last 24 hours, automated sessions excluded. service_role only.
- `public.fn_client_error_health()`: the numbers behind `poker_client_errors_10m`, `poker_client_error_users_10m` and `poker_client_error_top_code_users_10m`, collected every minute by `server/scripts/collect-monitoring-health.sh`. `poker_client_error_collect_ok` is 0 when that read failed.

## What the codes mean

- An engine code (`ACTION_CONTEXT_REQUIRED`, `SEAT_OCCUPANCY_REQUIRED`, `STALE_ACTION`, ...) or `HTTP_<status>`, source `GameServerAPI.engine_refusal`: the engine refused a request.
- The same codes with source `TablePage.action_error_shown`: the player saw the action error toast.
- `PLAYER_ERROR_SHOWN`: an error toast was shown to the player as written (`source` `Toast.error.shown`; `message` is the text).
- `BUY_IN_NOT_CONFIRMED`, `BUY_IN_CONFIRM_FAILED`: the buy-in modal could not confirm.
- `LEAVE_NOT_CONFIRMED` (or the engine's code), source `SeatLeaveIntent.*`: a leave was refused or failed.
- `TypeError`, `UNCAUGHT_ERROR`, source `window.onerror`: an uncaught exception.
- source `main.Unhandled_promise_rejection_caught`: an unhandled promise rejection.
- `PLATFORM_FROZEN` (also `55006`, and `P0001` with a `PLATFORM_FROZEN` message from builds before 2026-11-07): a real player's entry, buy-in or chip move was refused by the maintenance freeze. Nothing moved. These are not counted toward `ClientErrorSpike`; they have their own gauges, `poker_client_freeze_refusals_10m` and `poker_client_freeze_refusal_users_10m`, and the info alert `PlayersRefusedDuringFreeze` (a record in `operational_alert_events`, never a page). Match them to the freeze in `public.engine_maintenance_thaws`.
- `DailyDigest.error_one_person`: one person met one fault at least 20 times on two or more of the last 7 days, and at most 3 people met it. `detail.stuck` has the person, the fault, the times and the days. One player whose wheel receipt cannot be read (`WheelReceiptUnverified`) is raised within the hour by `WheelReceiptUnreadable`.
- `ENTRY_CONFIRM_HIDDEN` / `ENTRY_CARD_REOPENED`, source `SignUpHost.*`: the tournament Sign Up card was open with Confirm out of view, or was closed and reopened within 15 seconds. `context` has the event and the screen size. Counted by `PlayersCouldNotEnterTournament`.
- `Terms have changed. Refresh Club Arena before accepting`: the database refused the terms revision the client sends, so the player cannot enter Club Arena. Counted over an hour by `PlayersLockedOutByTerms` (critical at 3 players).
- `WheelReceiptUnverified`, source `DiamondWheelPage.spin` or `DiamondWheelPage.historyRow`: the Diamond Spins page could not read a receipt the server sent. One player is enough to matter: the same receipt is refused on every visit. Read the player's newest `wheel_spins` rows and pass them through `parseWheelSpinReceipt`. In December 2026 one player was kept off the wheel for four days this way.
- Anything else: the error's own code (a Postgres or PostgREST code) or name, with `source` naming the `reportError` call site.

## When it fires

1. `SELECT * FROM public.client_error_rates_10m ORDER BY bucket_start DESC, users DESC LIMIT 20;`
2. `SELECT received_at, code, source, route, app_version, message, context FROM public.client_error_events WHERE code = '<code>' ORDER BY received_at DESC LIMIT 20;`
3. Compare `app_version` with `https://smarter.poker/hub/club-arena/build-info.json`: a fault that started with a publish names its build.
4. Fix the cause at its source. Do not raise the threshold to silence a real fault.
