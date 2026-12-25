# 2026-12-22: no detector records a Horse pair as collusion

Owner ruling (Dan, 2026-12-22): "there can never be collusion if its against a horse".
Third part, after `20261222170143` (collusion rows and flags) and `20261222171903`
(the daily scan).

## What was wrong

- `lightning_integrity_signal` held 371 pair findings, every one between two Horses,
  246 of them open. Its chip-flow findings are also copied to `ca_collusion_signals`.
- `fn_ca_duel_pairing_scan` (daily) files a signal and an incident for two accounts
  that keep meeting heads-up and never asked whether one is a Horse. It has not fired.

## What changed

Migration `20261222195500`: the Lightning table skips a pair finding that includes a
Horse, the open ones are closed with the reason, and the duel scan has one more clause.
Findings between two people, single-player findings and every threshold are unchanged.

## Not changed

- `fn_union_integrity_sweep` can still raise its co-seating signal for a person and a
  Horse (once in 45 days). A change to the sweep must rehearse the whole sweep before
  commit (`tests/the-union-sweep-proves-its-budget-before-commit.law.test.ts`).
- The operator review lists (`fn_ca_integrity_chip_dump_pairs`,
  `fn_ca_integrity_soft_play_pairs`) are worked out when opened, store nothing, and
  still show Horse pairs with their Horse flag.
- `ca_promo_integrity_cases` still records a hand against a Horse. The rule ignores it.

Pinned by `tests/no-detector-records-a-horse-pair-as-collusion.law.test.ts` (real PostgreSQL).
