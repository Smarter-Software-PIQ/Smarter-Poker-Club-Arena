# tests/money-tripwire-excludes-horse-funding.law.test.ts

2026-12-23: Routine internal horse treasury top-ups (`chip_ledger.category = 'horse_funding'`) tripped the `platform_outflow` automatic emergency freeze. Migration `20261223203638` excludes `horse_funding` from both the `platform_outflow` sum and `by_route` breakdown, includes the top contributing category and amount directly in the alert summary and freeze reason, and preserves strict `service_role`-only execution.
