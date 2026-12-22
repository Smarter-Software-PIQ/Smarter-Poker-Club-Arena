# 2026-12-22: a routine promo record or a Horse pair is not chip dumping

Owner rulings (Dan, 2026-12-22): "there can never be collusion if its against a
horse", and for Quincy8524's refused 25 VIP signup chips, "ILL PAY QUINCY MYSELF NOW".

## What happened

Quincy8524 paid the 1 USD VIP signup at 15:56 UTC. The 500 Diamonds landed and the
25 promo chips were refused as `chip_dumping_disqualified`. His only record against
another person was one six-handed hand that he won.

## How it broke

`20261206184148` made any unreleased `ca_promo_integrity_cases` row a chip-dumping
disqualification and put that check in front of the 25 signup chips, the Bankroll
Challenge and its bonus. `fn_ca_promo_integrity_accept_hand` writes one of those
rows for every winner of a hand in which a player lost more than half of their
promo chips. Only a strictly heads-up hand can be attributed
(`provable_heads_up_lower_bound`, an amount above zero, and that amount is held on
the winner). Every other hand is written `evidence_only` with amount 0: a record
that promo chips changed hands in an ordinary pot. `20261214191500` added the check
to renewal chips, `20261218024339` kept it on the paid VIP signup, and
`20261218143127` excused pairs whose other player is a Horse.

Checked on production, read-only, 2026-12-22:

| Check                                                      | Result  |
| ---------------------------------------------------------- | ------- |
| Unreleased promo integrity cases                           | 226     |
| Of those, `evidence_only` with amount 0                    | 219     |
| Of those, proven heads-up, every one lost to a Horse       | 7       |
| Proven cases between two people                            | 0       |
| People refused by a routine record alone                   | 4       |
| Bankroll Challenges ended on routine records alone         | 3       |
| Open `collusion_tracking` rows whose pair includes a Horse | 426,034 |
| Open `collusion_tracking` rows between two people          | 48      |

## What changed

Migration `20261222170143`.

- `smarter_private.bankroll_challenge_has_chip_dumping`: a promo integrity case
  counts only when it is unreleased, proven heads-up, above zero and between two
  people. The other three grounds are unchanged.
- `collusion_tracking` refuses a pair that includes a Horse: an insert is skipped,
  so the rest of the scan's statement still lands, and an update that would reopen
  one is an error. `anti_cheat_flags` does the same for a collusion flag that names
  a Horse. The workers scan (`smarter-poker-workers`, `collusion-scan.ts`) still
  computes those pairs; the table no longer keeps them.
- Open Horse rows are closed (`cleared`, with the reason in `notes`), not deleted.
  The migration closes the chip-dump, soft-play and win-rate rows in one call
  capped at 60,000 rows and 4.5 seconds.
  `smarter_private.collusion_close_horse_pairs` closes the rest in later bounded
  calls; rows still open are ignored by the rule.
- Quincy8524: the owner sent 25 promo chips by hand (chip_ledger
  `d1eeb800-43b7-4da7-b896-b7a20df6dcd8`, 16:55 UTC). Both receipts are written
  before the rule changes, by the receipt writer the claim itself uses, so no
  retry path pays him again and his unpaid-chips alert closes.

## Not changed

The three Bankroll Challenges ended on 2026-12-22 stay ended, and the three open
CHIP_DUMP pairs between two people stay open, for the owner to decide.
`public.fn_ca_collusion_scan` (daily) still writes `ca_collusion_signals` for
Horse pairs, and 380,408 open TIMING_CORRELATION rows that name a Horse are still
open; both are follow-up work.

Pinned by `tests/a-routine-promo-record-or-a-horse-pair-is-not-chip-dumping.law.test.ts`
(real PostgreSQL; its first test shows the replaced body refusing the same player).
