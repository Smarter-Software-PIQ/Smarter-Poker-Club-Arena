# Rebuys And Horse Entries Read Promo Fee History By Index (2026-12-17)

Lane C of the 2026-12-17 "Unintended Delay Between Hands" incident (tournament bust and rebuy path).

## What Players Saw

Tournament tables paused after a bust. The owner's delay alert showed 52% of late tournament hands came right after a bust. `process_tournament_rebuy` averaged 1,184 ms per call (max 29.8 s) and horse late entries (`fn_register_horse_for_tournament_to_target`) took 3 to 11 s during the pre-start ramp. A slow rebuy also held its event's rebuy lane, so every other bust of the same tournament queued behind it.

## Why It Broke

Sampling `pg_stat_activity` for six live minutes caught 316 samples of slow rebuys. 255 of them were waiting on the disk (`DataFileRead` or `BufferIo`) inside the promo fee history reader, 23 were waiting on the event's rebuy lane behind such a rebuy, and about 30 were anywhere else.

The reader is the play-through fee state. 7,400 of the 7,813 open play-through grants belong to horses (66 to 85 grants each since 2026-11-17). Every horse entry changes the grant signature, so the next rebuy or entry finds the cached fee state stale and recomputes the member's whole fee history from the first grant, a month of rows. Those rows were reached through narrow indexes and then one random heap page per row. For one horse:

| Statement                                                                                                          | Rows | Disk reads | Time      |
| ------------------------------------------------------------------------------------------------------------------ | ---- | ---------- | --------- |
| Original entry fees (`ca_promo_event_fee_consumption_receipts` then `tournament_refund_entitlements` by ledger id) | 376  | 1,016      | 10,176 ms |
| Tournament fee sources (`accounting_tournament_fee_sources`, cover missing four columns)                           | 169  | 326        | 3,346 ms  |
| Whole fee state recompute                                                                                          |      | 1,345      | 13,997 ms |

On the 4XL database (64 GB) that month of history stayed in memory and the same work was cheap buffer hits. After the 2026-12-13 move to 2XL (32 GB, 8 GB shared buffers) those pages are evicted between a horse's entries, so each recompute paid about 1,300 random disk reads inside the rebuy call.

## The Fix

`20261217184239_promo_fee_history_reads_by_member_index.sql` builds three covering indexes concurrently, each keyed by the member the readers already filter on and carrying every column they read, so one member's history is a few contiguous index pages read index-only:

- `ca_promo_event_fee_consumption_receipts (club_id, player_id, earned_at) INCLUDE (charge_ledger_id, entitlement_id, gross_fee)`
- `tournament_refund_entitlements (user_id, source_ledger_id) INCLUDE (id, tournament_id, refund_wallet_club_id)`
- `accounting_tournament_fee_sources (club_id, player_id, charged_at) INCLUDE (rake_credit, id, rake_record_id, tournament_id, source_charge_ledger_id)`

No function, lock, lane, grant or money rule changed. An index cannot change a result; after apply the fee state of live horses was recomputed with index-only scans enabled and disabled in one rolled-back transaction and compared row for row.

## Hardening

`tests/promo-fee-history-reads-by-member-index.law.test.ts` keeps the three indexes built before their verifying transaction, refuses any later migration that drops them, and refuses a newer reader definition that drops the member filters or reads a column the covers do not carry (which would silently send every row back to a random heap read).
