# tests/reward-integrity-reader-is-not-a-sweep-check.law.test.ts

`public.reward_integrity_snapshot_v1` is the World Hub owner reporting reader (World Hub #3818/#3819), read-only and caller-driven, so it is exempted from `fn_ca_orphaned_checks()` with its reason in `ca_check_sweep_exemptions`. Before the exemption the watcher opened a drift incident for it every day from 2026-12-09 (778d0d84, e1bedf07) and the daily digest reported the aged-out one as past its deadline.
