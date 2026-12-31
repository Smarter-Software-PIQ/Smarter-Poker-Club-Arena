# A Diamond burn added up the whole Mint register

Read from production on 2026-12-31, read only. Alert row 466546 (`ScheduledJobFailing`, 11:20Z).

- `expire_lifetime_vip_diamond_lots_for_user` calls `fn_ca_burn` once per lot. `fn_ca_burn` summed every Diamond row of
  `ca_mint_ledger` to fill `supply_after`.
- Lots due by 2027-01-01 12:00Z: 64. Due by 2027-02-01: 956.

`EXPLAIN (ANALYZE, BUFFERS)`, one run each, while the database was busy:

| read                                   | rows    | pages  | time     |
| -------------------------------------- | ------- | ------ | -------- |
| the register, as `fn_ca_burn` reads it | 958,284 | 46,012 | 2,349 ms |
| `smarter_private.diamond_supply_parts` | 27,880  | 223    | 335 ms   |

The times are single runs and vary with load; the pages are the comparison to rely on.

Both totals were 136,775,007.

**Not fixed here.** Chip burns still add up the chip rows (about 852,000), because no running total exists for chips.
So do several other Diamond writers, such as `fn_poker_diamond_tournament_settle_fee`.

**On disposable PostgreSQL** (20,001 rows): the old body reads all 20,001 register rows for one burn. The new one reads
none, and every answer, balance, journal row and register row is the same, including the refusals and the replay.
