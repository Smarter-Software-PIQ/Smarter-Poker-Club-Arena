# tests/orphaned-checks-watch-never-races-its-daily-cadence.law.test.ts

`fn_ca_orphaned_checks_watch()` runs once daily (`18 6 * * *`), so its `ca_detector_registry.auto_resolve_hours` must be at least 72 hours (3x daily cadence), its `dedupe_key` must stay stable (`'orphaned-checks'`, never rotating by `CURRENT_DATE`), and closing its `financial_alerts` mirror on zero orphans must record a non-empty `resolution`. This prevents `ca-incident-escalation-tick` from falsely retiring an active multi-day orphan as `aged_out_unverified` at 24h while the daily watch opens a duplicate incident.
