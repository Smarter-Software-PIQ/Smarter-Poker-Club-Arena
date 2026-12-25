# omahaBetReadIsLifetime: Authority For The Live Switch

**Evidence NOT MET (2026-12-11, graded once on bars `plo-lead16-01BNteGa/record19/BARS.md`, sha256 877b52a5d98bcfc88cb6381623a2a116200f70c8450888b02d81d017314f85c9, hashed before any grade): B4c fails. The pure lifetime record makes the over-fold option's added calls against the top PLO5 player on his bluff-heavy days worse than the 72 h record, by -5,469 +/- 1,946 bb (2.8 SE).** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`; ships dark. Built by lead-19 worker record19 (session 01UxDLnG) on the owner's standing rule: per-opponent reads come from the LIFETIME record of every previous hand, from hand 1, for persons and Horses alike; never a warm-up.

**State: OFF** (release default: no switch row; never switched).

## The Defect It Answers

The per-opponent bet record (`HorseOmahaBetRead`) is memory only. At every engine boot (a release about every three hours) each worker rebuilds it from the last 72 hours of people hands, then learns live. The same player is read on 3 hours of history right after a boot and on about 3 days before the next, and workers that booted at other moments read him differently. Root cause: `docs/horse-root-causes.d/the-bet-record-was-a-boot-window-not-a-lifetime.md`.

## What It Does

PLO4/PLO5 cash. With the option on and the decision's game's lifetime layer committed, every read of the bet record in the decision adds, cell by cell, the LIFETIME LAYER. The layer holds the learners' own per-hand increments of every stored hand at or before the boot read's start, from the first one, UNWEIGHTED (no recency of any kind). So the decision reads every hand settled before it, and every worker reads the same record. Each game loads on its own chain from `horse_own_record_hands` and is committed on its own. A decision never waits. Until its game commits it reads the 72 h store (receipt `omaha_bet_read_lifetime_not_ready_seen`). While on, the worker writes the hands it owns with a person dealt in. Production also needs the table back-filled (`server/scripts/horse-own-record-backfill.ts`, a database write).

Per-hand receipt: in a postflop decision that read the layer (telemetry armed), the same decision is made again with the option off on the rewound RNG (telemetry suspended); a different action records `omaha_bet_read_lifetime_changed` (off action > on action), as `omahaPeopleTablesArePerPlayer` does. Its cost law allows 3x for that counterfactual (measured 1.00 on the law's set).

No identity input, no unshown card: the increments are the learners' public facts. PLO6, tournaments and Hold'em are untouched.

## Grade (one build, one grade)

| Bar                                                                      | Recorded                                                                                                                                                                                                                                                                         | Verdict  |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| B1 flag-off                                                              | see the pull request (horse-flag-off-check --set full, origin/main vs head)                                                                                                                                                                                                      | see PR   |
| B2a start-up per game                                                    | 32,300 PLO rows of the lifetime (PLO4 9,955, PLO5 22,345), 1,080 B a row; each chain pages every family (NLH 18,827 rows taken at the PLO mean): about 55 MB a chain, 9.2 s at 6 MB/s, plus build 80 ms (PLO4) and 141 ms (PLO5); about 9.3 s, limit 15 s                        | PASS     |
| B2b lane slice                                                           | largest build slice 12.0 ms (PLO4), 7.1 ms (PLO5); limit 250 ms                                                                                                                                                                                                                  | PASS     |
| B2c independence                                                         | worker runtime: a hung or failed read of one game leaves the other committed; a decision before any commit answers; 6 of 6                                                                                                                                                       | PASS     |
| B3 replay vs live                                                        | real: 300 sampled nodes of the Nov 20-Dec 11 facing-bet job at the real engine boots, worker record == replay record on 300 of 300 (every row and the population); the 72 h record differs on 300 of 300. Synthetic law: every node after a boot of a ten-day, three-boot export | PASS     |
| B4a all people                                                           | 733 nodes (lifetime changes 586, 72 h 688): lifetime +20,520 bb, 72 h +24,456 bb; difference -3,936 +/- 2,182 (1.8 SE)                                                                                                                                                           | PASS     |
| B4b without the top person                                               | 115 nodes (105 / 110): +302 vs +376; -74 +/- 65                                                                                                                                                                                                                                  | PASS     |
| B4c top person, bluff-heavy (Nov 20-Dec 3, Dec 8 7:34 PM-Dec 10 5:33 PM) | 537 nodes (416 / 504): +19,620 vs +25,089; -5,469 +/- 1,946 (2.8 SE)                                                                                                                                                                                                             | **FAIL** |
| B4d top person, value-heavy (Dec 4-Dec 8 7:34 PM)                        | 54 nodes (42 / 50): -347 vs -1,572; +1,224 +/- 653                                                                                                                                                                                                                               | PASS     |
| B5 value-only bettor                                                     | 1,007 heads-up turn/river states: calls on his lifetime record 384 to 339 (days 4 to 10) against 401 on his 72 h record; no state calls on lifetime that folds on 72 h                                                                                                           | PASS     |

Information (not a bar): since the Dec 10 restore, top person 27 nodes: +945 vs +563, +382 +/- 711.

Reading: the lifetime record is consistent and safe against value bettors. It calls the top player less (his earlier history shows more value), so it gives up about 5,500 bb on his bluff days and saves about 1,200 bb on his value days. Overall it is behind by 1.8 SE. Recency enters only through an explicit, measured weighting; a weighted variant is not built here.

## Prior anchor

- Baseline: equilibrium, as each consumer of the record already anchors (unchanged).
- Population weight: the people cells of the same store plus the layer (lifetime people).
- Own record: his lifetime record, unweighted.
- No unshown cards: increments come from public actions and showdown reveals only.

## Watch And Rollback

- Not to be switched: Evidence NOT MET.
- If ever on: any receipt outside PLO4/PLO5 cash, `omaha_bet_read_lifetime_failed_*` or a decision over 50 ms rolls it back. So does a fall below 0 by more than 2 SE in the calls it adds against people, once there are at least 30.

## Replay

- Replay: NOT RUN (the audited node replay builds no opponent record from history, so the lifetime layer cannot act there; the grade is the memory-ON real-node replay in the Grade table: 9,341 turn/river facing-bet nodes, Nov 20-Dec 11, export from the first people PLO cash hand 2026-07-22, 41,050 record hands)

## Off Status

- Off status: dead. Its one grade failed B4c: -5,469 +/- 1,946 bb against the top PLO5 player on his bluff-heavy days.
