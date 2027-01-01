# tests/the-own-phone-rule-survives-every-rewrite.law.test.ts

## What this law enforces

- The newest definition of every Club Arena function that refuses or takes back a promo over a shared device applies the own-phone rule (Dan, 2027-01-01).
- A new function that matches players by device uses `fn_ca_evidence_devices` or `fn_ca_has_own_phone_and_number`, or is named with its reason.
- An automatic reclaim may take only the free signup bonus; the database trigger that refuses anything else is never dropped.

## Proof

- `tests/the-own-phone-rule-survives-every-rewrite.law.test.ts`
- `tests/unit/ownPhoneOwnNumberIsNeverFlagged.pg.test.ts` replays the 2026-12-31 incident on PostgreSQL 17.
