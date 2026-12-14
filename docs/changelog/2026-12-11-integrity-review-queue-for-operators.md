# 2026-12-11 An integrity review queue for operators

Security lane Y1 (live-play integrity). Migration
`supabase/migrations/20261211150730_integrity_review_queue_for_operators.sql`.

## What existed

- `smarter-poker-workers` collusion-scan writes `collusion_tracking`
  (CHIP_DUMP from hand winners, SOFT_PLAY from checked-down pots, timing, win
  rate); the Anti-Cheat page reads it through `detect_collusion_pairs`.
  SOFT_PLAY has found nothing since 2026-10-31.
- `fn_ca_collusion_scan` (cron `ca-collusion-daily`) writes one-way hand flow
  to `ca_collusion_signals`, which nothing in any repo reads.
- `detect_multi_account_v3` matches accounts by IP and device platform-wide,
  service_role only, with no notion of a club or of playing together.
- The engine's `IntegrityFeed` is observe-only, off by default, and only logs.

## What this adds

Three on-demand detectors for a club's operators, read over the club's newest
hands (default 5,000, cap 10,000, window up to 14 days). No table, no cron, no
repair, no automatic action (CLAUDE.md 10.11/10.12): a product review queue.

1. `chip_dump`: one-way hand flow from `ca_hand_transfers` (ratio >= 0.85,
   >= 40 big blinds, >= 8 hands) with the giver's behaviour (folds, folds to a
   bet of a third of the pot or less, showdowns with high card or a pair), plus
   cashier chains from `chip_ledger` (player -> agent wallet -> another player
   within 24 hours and 5% of the amount, at least twice).
2. `soft_play`: heads-up postflop pots where a pair bets or raises into each
   other at most half as often as they do against everyone else, z >= 3.
3. `multi_account`: accounts sharing a device fingerprint, verified phone or
   signup device claim who sat in the same hand or entered the same
   tournament in this club in the window.

Reads: `fn_ca_integrity_review_queue(club, kind, days, max_hands)` for
club integrity reviewers (`fn_ca_can_review_integrity`) and union overseers;
the World Hub API calls the service-role `fn_ca_integrity_review_queue_for`.
The horse flag is returned as data and masked to a uniform false for a
reviewer `fn_can_see_horse_flag` does not admit. Horses are detected exactly
like people (10.5); a horse pair is a HorseBehavior defect an operator sees.

Decisions: `fn_ca_integrity_escalate_pair` opens one `anti_cheat_flags` row
per player (club_id set) in the existing flags queue, once per open pair; the
existing `fn_review_anti_cheat_flag` closes it.

## Proof

`scripts/ci/test-integrity-review-queue.py` (workflow
`integrity-review-queue.yml`) installs the migration on a throwaway PostgreSQL
over a stub schema: 23 checks, each detector flags its seeded pattern and not
the fair game, a horse pair is flagged identically, authority and masking
hold, escalation is idempotent. Production timings were measured read-only
with the bodies as `pg_temp` functions inside a self-aborting DO block: union
club chip_dump 1.5 s, soft_play 2.4 s, multi_account 1.2 s; a small club 6 ms.

## Found, not fixed here

`fn_union_integrity_sweep` leaves horses out of its agent-roster and
co-seating signals (`20261009180401_an_agent_roster_counts_no_horse.sql`,
"A horse is the house's own simulated player"), the shape 10.5 and 10.8
forbid. Reported to the coordinator for its own change.
