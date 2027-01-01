# tests/own-phone-and-number-is-never-flagged.law.test.ts

## What this law enforces

- A player with a verified number no other real account holds, and a device no other real account has used, is never flagged by the signup bonus checks or the post-award reclaim (Dan, 2027-01-01).
- The post-award reclaim takes back only the free signup bonus, never prizes or other promos, and tells the Midway Union owner whenever it takes chips.
- Duplicate number, VoIP number and duplicate or disposable email checks stay enforced.

## Proof

- `tests/own-phone-and-number-is-never-flagged.law.test.ts`
- `supabase/migrations/20270101074500_own_phone_and_number_is_never_flagged.sql`
