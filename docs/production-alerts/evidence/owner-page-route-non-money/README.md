# Owner page route still paged non-money kinds after 2026-12-10 "NARROW"

Read 2026-12-11T04:05Z, PokerIQ-Production, by the Production Alerts PRIMARY lane.

- `public.notifications` for the owner, `data->>'source' = 'owner-real-alert'`, after the
  20261210073140 install: one row, 2026-12-10 17:20:00 UTC, title "Merged Migration Not
  Installed", kind `migrations`. Not present in `operational_notification_destinations`.
- `push_outbox` for the owner, event `system`, status `sent`, latest 2026-12-10 17:20:00 UTC.
- Live `public.fn_ca_a_real_alert_reaches_the_owner()` md5(prosrc) `31a18e6e47117c5dabaa59a04a40f13e`;
  it calls `fn_raise_notification(..., 'system', ...)` for every kind `fn_ca_owner_page_kind` returns
  (dealing, restarts, releases, daily_window, migrations, cutover_readiness, hand_delay, money).

Pre-fix proof: with the migration removed, `tests/the-owner-page-route-hears-only-money.law.test.ts`
fails 2 of 3; with it, 3 of 3 pass, together with the five neighbouring owner-route law tests
(2560 assertions across 6 files).

## Release state

Candidate from the Production Alerts PRIMARY lane, held with a `[do-not-ship]` head commit
because this session could not open a draft PR (the GitHub API refuses this repository under its
old owner path). REVIEW releases it by pushing a commit without the marker or by marking its PR
ready. The migration installs only through `apply-merged-migration.yml` after merge.
