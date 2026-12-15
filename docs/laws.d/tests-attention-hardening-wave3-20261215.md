# `tests/attention-hardening-wave3-20261215.law.test.ts`

## What this law protects

Prevents alert-lifecycle and proof wiring regressions discovered during the post-Wave-2 end-to-end audit (`2026-12-15`):

1. **`ProviderAccountTokenExpiringSoon` resolution**: `public.fn_provider_account_observe` resolves open `firing` `ProviderAccountTokenExpiringSoon` alerts whenever a complete `vercel:token` snapshot no longer sees that token expiring within 14 days (and ignores null/non-positive `expiresAt`).
2. **Deterministic proof coverage**: `public.fn_sp_original_alert_proof(bigint)` proves `ProviderAccountTokenExpiringSoon` (`provider_token_rotated_or_removed`) and companion `owner-operational-notifications` `engine_break_failed:%` alerts (`maintenance_break_recovered_and_hardened`, e.g. alert `456058`).
3. **Producer registry**: `docs/reliability-controller/alert-producer-resolution.json` documents both `ProviderAccountWatchCoverageGap` and `ProviderAccountTokenExpiringSoon` under `worldhub.provider-account-watch`.
