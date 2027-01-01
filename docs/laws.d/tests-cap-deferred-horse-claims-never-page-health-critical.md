# tests/cap-deferred-horse-claims-never-page-health-critical.law.test.ts

`fn_ca_diamond_health()` excludes only active `DR7:user_over_daily_cap` horse claim deferrals with >= 48h before expiry and 5m reset grace, while `fn_ca_horse_claim_due` defers partial payouts immediately on `limitReached`.
