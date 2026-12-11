# 2026-12-11: the owner page route hears only money

The owner decided on 2026-12-10 ("NARROW") that he hears only money. 20261210073140 closed the
Reliability Controller's outbox, but the AFTER INSERT trigger on `operational_alert_events`
(`fn_ca_a_real_alert_reaches_the_owner`) still paged his phone for seven non-money kinds and sent
"Merged Migration Not Installed" on 2026-12-10 17:20 UTC. Migration 20261211040738 holds every
non-money kind in the store (recorded in `ca_owner_page_state`) and pages only `money`.
Law: `tests/the-owner-page-route-hears-only-money.law.test.ts`.
Evidence: `docs/production-alerts/evidence/owner-page-route-non-money/README.md`.
