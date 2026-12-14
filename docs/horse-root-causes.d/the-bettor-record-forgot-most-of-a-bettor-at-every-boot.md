---
group: Opponent Memory
options: [omahaBettorRecordCoversRaisesAndEveryHand]
guards:
  [
    server/src/engine/aBettorRecordPricesTheSameWhoeverTheBettorIs.law.test.ts,
    server/src/engine/theEveryHandBootRecordIsTheRecordOfEveryHand.law.test.ts,
    server/src/engine/anOmahaBettorRecordCoversRaisesAndEveryHandIsFast.law.test.ts,
  ]
---

### The Bettor Record Forgot Most Of A Bettor At Every Boot, And Never Read A Raise (omahaBettorRecordCoversRaisesAndEveryHand, lead-20 plo-horsebettor, 2026-12-13, ships dark)

- Symptom: the over-fold fix (`omahaFacingBetPriorIsPeopleMeasured`, ON) prices a bettor as his own shown record over people's cell. Against bettors with no record the price is people's cell alone, and the calls it adds there lose: 155 added calls against bettors whose record was empty in 126 cases, -13.8 +/- 6.0 bb each (Nov 27 to Dec 13, lane folder `live20`, item 1b), most of all calls of raises (7 calls, about -100 bb each).
- Why and how it got there, three causes measured on the heads-up turn and river wagers a Horse had to answer since Dec 10 (lane folder `plo-horsebettor`, `src/measure.py`):
  1. A raise read no record at all. The learner has kept every player's first-raise cell per street since 2026-11-20 (`Row.cellR`), but the price passed `record: null` for a raise ("a raise has no per-opponent record cell").
  2. The record is memory only and each boot (about every 80 minutes on Dec 13) rebuilds it from the hands of the last 72 hours that a person was dealt into (`HorseExploitHydrator`, `.eq('has_human', true)`). A live worker learns every hand it completes, so a bettor's hands with no person in them are known only until the next boot. For such bettors the cell held a shown bet in 23% of the spots (52 of 224); with every hand of the same 72 hours it would in 70% (157 of 224). People's records do not change (233 of 273 either way).
  3. The receipt `omaha_people_prior_record_read` fires only when the cell holds a shown bet. An empty cell left no trace, so the gap was invisible in telemetry.
- What was NOT built: a table measured on Horse bettors and chosen when the bettor is a Horse. The owner's rule 8 (CLAUDE.md section 10.5, the October 27, 2026 update; laws `anOmahaRuleNeverKeysOnPersonVsHorse`, `anOmahaFacingBetPriceNeverKeysOnIdentity`) forbids a strategy selected by the person / Horse label. This fix reads the bettor's own observed play, by one rule for every bettor.
- Fix (behind `omahaBettorRecordCoversRaisesAndEveryHand`, default OFF, read `=== true`; PLO4/PLO5 cash turn and river, a Horse facing a wager): (1) a raise reads the bettor's first-raise cell through the one record key (`omahaOwnRecordKeyOf` with `raise`), against people's raise cell, through the one ratio; (2) an every-hand layer per game holds the hands of the boot window that the boot read does not load (`omahaBetReadEveryHandBuilder`; one keyset page function `fn_horse_bet_record_other_hands_page`, hands that reached the turn, newest first, the boot read's 12,000 cap) and is added to every record read inside the option's frame; (3) receipts `omaha_bettor_record_cell_empty`, `omaha_bettor_record_raise_read`, `omaha_bettor_record_every_hand_read`, and the per-hand rule receipt `omaha_bettor_record_changed`.
- Guard: the three laws above. The same spot with the same record prices the same whoever the bettor is; the frame's row is the row of every hand and people's cells never move; the decision cost stays under 3x.
- Landing (tools20, 2026-12-13, superseding #13365): the option code, register migration, tests and record land without the page function, its index on `hand_history` and the worker's per-game load (and their law). Without them nothing loads the every-hand layer and the option falls back to the boot read's record (cause 2 stays open); the raise cell (cause 1) and the empty-cell receipt (cause 3) are in.
- Grade: see `docs/horse-option-authority.d/omahaBettorRecordCoversRaisesAndEveryHand.md` (bars `plo-lead16-01BNteGa/plo-horsebettor/BARS.md`, sha256 3a2e37cd2fd268f4e5952c1e2163f92afafcac4f91b31df50d9d3986af81c74e, hashed before any grade run).
- Gap (open): a bettor's own cell stays thin even with every hand (median 1 shown bet in the cell against 8 pseudo-bets of people's cell), so the price moves little for a bettor who plays few hands; the record cannot say more than the bettor has shown. The every-hand load is not landed: it needs the page function and its index (migration `20261213215439` of #13365; without the index one page of 1,000 rows walks 23,900 rows in 3.4 s) and a new grade. The replay tooling did not model the hands with no person that a worker learns live since its boot; `--betread-every-hand` adds them.
