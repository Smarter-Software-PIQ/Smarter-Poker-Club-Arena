# tests/phase16-db-2xl-tier-scorecard-and-cron-stagger.law.test.ts

Guards Phase 16 tier-aware 2XL/XL evaluation in `public.fn_ops_db_headroom_scorecard(uuid)`, heavy hourly audit cron staggering (`spin_unpaid_check` to `27 * * * *` and `ca-conservation-sweep-hourly` to `42 * * * *`) synced with `docs/attestation/cron-roster.tsv`, tier-aware `PlatformHeadroomCard` badge/gate rendering without false Hold On 4XL on live 2XL or null telemetry, and tier-aware read-only `scripts/ops/db-2xl-headroom-delta.mjs` evaluation.
