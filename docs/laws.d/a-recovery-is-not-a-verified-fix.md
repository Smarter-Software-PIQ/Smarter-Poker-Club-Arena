# tests/a-recovery-is-not-a-verified-fix.law.test.ts

2026-12-09: fn_sp_original_alert_proof called three recovery shapes (Alertmanager resolved twin, a local runtime's next clean run, the engine crash alarm's resolved event) verified fixes, so the digest filed 337 Alertmanager firings in 14 days under "fixed". They now answer recovered with "cause not yet verified fixed" and no fix kind; only verified_fixed or a reviewed finding verifies. A recovery is never a verified fix.
