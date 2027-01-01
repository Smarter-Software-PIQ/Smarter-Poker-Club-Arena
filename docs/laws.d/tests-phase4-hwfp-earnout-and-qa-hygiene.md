# tests/phase4-hwfp-earnout-and-qa-hygiene.law.test.ts

## What this law enforces
- `smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)` reads `hw_fp` from `auth.users.raw_app_meta_data`, denies collisions (`duplicate_hardware_fingerprint`) against `public.ca_signup_promo_identity_claims`, and atomically reserves `'hw_fp'` alongside `'phone'`, `'email'`, and `'device'`.
- `smarter_private.fn_ca_free_bonus_earnout_status(uuid)` computes authoritative play-through earn-out milestone progress from `public.ca_promo_play_through_grants`.
- `smarter_private.fn_ca_classify_profile_synthetic(uuid)` and `smarter_private.fn_ca_synthetic_qa_hygiene_summary(timestamptz)` separate real human signups (`smarter_private.sp_real_humans`) from synthetic QA/post-deploy probe rows.

## Proof
- `tests/phase4-hwfp-earnout-and-qa-hygiene.law.test.ts`
- `supabase/migrations/20261230043000_phase4_hwfp_earnout_and_qa_hygiene.sql`
