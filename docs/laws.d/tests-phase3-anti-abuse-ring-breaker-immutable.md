# Law: Phase 3 anti-abuse — immutable identity claims, 2-hop ring closure, circuit breaker, campaign gate, and chip-dump guard

## What this law enforces
- `public.ca_signup_promo_identity_claims` supports `'phone'`, `'device'`, `'email'`, and `'hw_fp'` identity kinds and is enforced append-only via `zz_ca_signup_promo_identity_claims_immutable` (`BEFORE UPDATE OR DELETE`), so account deletion or credential unlinking cannot erase prior claims.
- `smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)` checks disposable email domains, canonical email identity claims, 2-hop transitive identity rings (`fn_ca_find_linked_accounts_2hop`), and global/subnet circuit breakers (`fn_ca_free_bonus_circuit_breaker`), while sending non-leaking official DM copy that never exposes internal reason codes to attackers.
- `smarter_private.promo_campaign_verdict` gates Club Arena promotional campaigns on `smarter_private.fn_ca_account_promo_eligible(uuid)`.
- `smarter_private.fn_ca_check_free_bonus_chip_dump(uuid, uuid, numeric)` flags and auto-reclaims linked free-bonus chip dumps with zero human alerts.

## Proof
- `tests/phase3-anti-abuse-ring-breaker-immutable.law.test.ts`
- `supabase/migrations/20261230023000_phase3_anti_abuse_ring_breaker_immutable.sql`
