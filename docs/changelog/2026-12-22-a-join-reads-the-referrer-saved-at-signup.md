# A join reads the referrer saved at signup (2026-12-22)

Reported: Leigh2775, referred by bubbaflex, was placed under the club owner. Not the first report.

## Cause

Placement read three records, all written after signup. If the later step never ran, or the automatic KINGS CLUB join ran first, the referrer already saved on the account was ignored. Read from production: Mighty0521 (`?i=4D83858` in `club_join_path`) and ARCHIKNOCK (`referral_player_number` 1022644). Leigh2775's account holds no referrer at all: that loss is before signup, fixed in World Hub PR 4514. Which link Leigh used is not proven.

## Fix

- `20261222073807_a_join_reads_the_referrer_saved_at_signup.sql`: `club_placement_referrer`, which every member-creating door asks, falls back to the account's signup record (`signup_record_referrer`). Precedence, blocked invites and the owner fallback are unchanged. It moves no existing member and pays nothing.

The app's own share links are fixed separately: `2026-12-22-shared-links-credit-their-sender.md`.

## Proof

`scripts/ci/test-recorded-referral-placement.py` reproduces both production shapes on the old functions, then proves every link form, the automatic chip join, precedence, the blocked self referral and the owner fallback.
