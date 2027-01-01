# tests/hwfp-never-hard-blocks-phone-or-signup-bonus.law.test.ts

## What this law enforces

- `smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)` must never hard-deny free signup chips on `hw_fp` alone (`duplicate_hardware_fingerprint`) and must never reserve `'hw_fp'` as a global unique key in `public.ca_signup_promo_identity_claims`, because identical consumer hardware models in the same timezone (especially iPhones on iOS Safari) produce identical `hw_fp` hashes across unrelated players and IPs.
- All unique-identifier anti-abuse checks remain enforced: phone uniqueness, VoIP/burner detection, canonical email, persistent `device_id`, IP, `/24` subnet farm, and 2-hop ring.

## Proof

- `tests/hwfp-never-hard-blocks-phone-or-signup-bonus.law.test.ts`
- `supabase/migrations/20261231164500_remove_hwfp_standalone_hard_block.sql`
