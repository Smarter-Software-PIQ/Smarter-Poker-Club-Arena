# HVH-TRN2 — independent audit of 5,000 real NLH tournament Horse decisions (Dec 1-9, 2026 Chicago)

Auditor: audit-trn2, independent (read no Horse option code, authority file, bar, grade or other lane worker folder; did
not look at which decisions any option changes; scores no option). Method pre-registered in `METHOD.md`
(sha256 `9f59b78a6422d1b1f7cf90f10e1410da217bc7995bdbba74c4d35604b2903f23`, hashed 2026-12-10 16:01 CST before any
judging). Deviations made after the first engine runs are listed below with their reasons.

## Result
- **5,000 judged preflop decisions: 2,051 CORRECT, 2,949 MISTAKE (59%)**, plus 2,657 UNJUDGED rows (reason recorded).
- MISTAKE severity (EV loss vs the best action): median 1.43 bb (IQR 0.94-2.20), n 2,949.
- What the better action is (kinds, a node can name several): non-all-in raise 2,472, call 939, all-in 868, fold 62.
- **Read the MISTAKE rate with the sensitivity check:** if non-all-in raise sizes are removed from the menu (best of
  fold / call / all-in only), 929 of 4,090 non-raise recorded decisions are MISTAKES (23%). Most of the 59% is the model
  pricing a small raise (3-bet, min-open) against the MEASURED fold rates of the pool (e.g. Horse openers fold 52-60% to
  a 3-bet; Horse big blinds at <=10 bb fold 80% to a min-raise but 54% to a jam). Those prices assume opponents keep
  responding as measured; they are exploitative, not equilibrium, prices.
- Facing a jam (FJ) the Horses are almost always right: 881 CORRECT / 19 MISTAKE.

## Counts by stratum (judged CORRECT / MISTAKE; UNJUDGED rows in the pack with reasons)
| stratum | meaning | CORRECT | MISTAKE | UNJUDGED (cards unknown / multiway / ICM field missing / mystery active / range refused) |
|---|---|---|---|---|
| FJ   | facing a jam or re-jam (or a call that puts hero all-in) | 881 | 19 | 161 / 135 / 92 / 4 / 0 |
| FRB  | facing one non-jam raise in SB/BB, <=25 bb | 154 | 846 | 30 / 242 / 113 / 28 / 0 |
| FR25 | facing one non-jam raise, other seats, <=25 bb | 304 | 296 | 298 / 1 / 112 / 1 / 0 |
| FR40 | facing a non-jam raise, 25-40 bb | 80 | 520 | 242 / 56 / 55 / 2 / 0 |
| FRD  | facing a non-jam raise, >40 bb | 90 | 510 | 237 / 63 / 53 / 0 / 4 |
| FI15 | first in, <=15 bb | 362 | 438 | 299 / 0 / 79 / 1 / 0 |
| FI25 | first in, 15-25 bb | 180 | 320 | 299 / 0 / 49 / 1 / 0 |

Sensitivity (no non-all-in raise sizes; recorded raises excluded): FJ 869/19, FRB 545/418, FR25 342/103, FR40 380/123,
FRD 442/59, FI15 474/158, FI25 109/49 (CORRECT/MISTAKE).

Tags (CORRECT / MISTAKE): with people 330 / 305; without people 1,721 / 2,644; heads-up 254 / 289; three-handed 289 / 384;
satellite seat line 199 / 370; pay-jump (ICM-relevant) 579 / 807. Per stratum with people / without:
FJ 107/0 vs 774/19, FRB 15/87 vs 139/759, FR25 94/49 vs 210/247, FR40 19/44 vs 61/476, FRD 24/44 vs 66/466,
FI15 56/41 vs 306/397, FI25 15/40 vs 165/280.
Formats (CORRECT / MISTAKE): MTT 671/782, PKO 328/391, fixed bounty 138/173, mystery (pre-activation) 198/250,
satellite MTT 186/298, satellite SNG 147/506, SNG 35/43, Spin 348/506. Chip EV 1,472/2,142; ICM 579/807.
Recorded action (CORRECT / MISTAKE): fold 556/1,658, call 472/409, raise 390/520, all-in 633/362.

## Validation
- **Second evaluator** (treys Monte Carlo on the exact hero cards vs the exact opponent combos, no class table) on 300
  random judged decisions: verdict agreement 290/300 (96.7%), same best action 294/300, mean |dEV| 0.16 bb (p95 0.65);
  flips MISTAKE->CORRECT 2, CORRECT->MISTAKE 8.
- **ICM**: 1,207 ICM nodes with a field of <=11 players re-priced by Monte Carlo Harville (20,000 draws) vs exact
  Harville: verdict agreement 1,199/1,207, mean |dEV| 0.036 bb (p95 0.14, max 0.63). 179 ICM nodes (field >11) are
  Monte Carlo only.
- **Realised chips** (chip-EV nodes without bounties, recorded non-fold actions, realised = (end stack - stack behind at
  the decision)/bb, residual = realised - modelled EV of the recorded action):
  all 1,542 nodes -0.52 +- 0.30 bb; recorded raise (non-all-in) -0.06 +- 0.51 (n 524); all-in -0.80 +- 0.41 (n 562);
  call -0.70 +- 0.65 (n 456); hands ending preflop after a jam/call -0.92 +- 0.39 (n 685).
  The model is somewhat optimistic for jams and calls (about 2 SE); for raises it matches realised chips. Counterfactual
  actions (the "better" action not taken) cannot be checked against realised chips.
- **Realisation model** R(SPR, position) fitted on 2,144 Horse-vs-Horse two-way flops (both players' cards known, fit hands
  = sha256(hand id) starting 0-3, never judged): OOP/IP R = 1.04/0.97 (SPR<1, n 95), 0.95/1.04 (1-3, n 532),
  0.90/1.08 (3-6, n 781), 0.83/1.15 (6-12, n 498), 0.70/1.26 (12+, n 238); bootstrap SE 0.08-0.48; half-split
  out-of-sample residuals all within 1.5 SE (rfit.json).

## Limits (read before using the pack)
- **Folded-card selection**: Horse hole cards are known for all continues but only for about 44% of folds facing a raise
  and about 6% of first-in folds in this sample. Unknown-card folds are UNJUDGED; the judged folds are a selected subset
  and their MISTAKE rate (1,658 of 2,214) is NOT the Horses' overall fold quality.
- Ranges are sizing-blind bands over one hand order; response frequencies are measured per cell (each player counted
  once, mean of per-player frequencies; refused if one player >30% or <8 players) and assumed static.
- Re-raises over hero's raise are treated as all-in; players behind who flat are ignored; 2+ callers of a jam are
  modelled as the first caller; facing an all-in, a raise is priced as the call.
- ICM uses expected stacks on postflop (realised) branches. MTT fields away from the final table are rebuilt from each
  other table's latest hand (accepted within 15% of playersLeft); 553 ICM-relevant nodes could not be rebuilt (UNJUDGED).
- Bounties: PKO = 0.5 x head cash + 0.5 x head at 50% of face; fixed bounty at face; mystery after activation UNJUDGED.
  $ -> chips at starting_chips / (buy-in - bounty); freeroll bounty events (buy-in <= bounty) use entrants x starting
  chips / prize pool instead.
- Preflop only. 2,657 UNJUDGED rows: cards unknown 1,566 (capped sample of 300 per stratum), multiway 497, ICM field
  missing 553, mystery active 37, range refused 4.

## Deviations from METHOD.md (all decided before the pack was frozen; earlier runs not used)
1. 16:19 CST, after engine run 1 (65% MISTAKE): response cells pooled COLD players with the player already in the pot and
   were size-blind, so the smallest raise always bought the same fold equity. The cell key gained ROLE (cold / already
   raised / already called) and FACED-SIZE bucket (raise-to / previous bet <2.25, 2.25-3, >=3); fallback drops size last.
2. 16:24 CST, bug: facing an all-in, a raise had an uncontested-pot branch. Now priced as the call.
3. 16:32 CST, 556 of the 5,000 selected became UNJUDGED (ICM field / range) -> reserve top-up per stratum (next eligible
   decisions in sha order) until each stratum's JUDGED count reached its quota.
4. Interpretations: "tagged first" = tagged decisions (round-robin PEOPLE/HU/3H/SAT/PAY) capped at 60% of a stratum's
   quota so untagged spots are not crowded out; FJ also takes a call that puts hero all-in; a band is never narrower than
   0.3% of hands; equity table at 16,000 boards per class pair.

## Files
- `HVH-TRN2.nodes.jsonl` (sha256 `84b64ccfb2ddaabc618c85952b7ce0ec57ced0d67276b70a6b492dcbd318ca4f`, 7,657 lines): the
  `--placed` pack for `server/scripts/audited-decision-replay.ts`. Each line: hand, seat, street "preflop", k, recorded
  {action, amount in bb (raise-to)}, verdict CORRECT | MISTAKE | UNJUDGED:<reason>, cls ok|bad|unjudged, better, finding
  (= stratum), prices {tol, oneStreet{fold, call}, twoStreet (same: one price model), raise [[raise-to bb, EV, EV]...]
  with all-in as the last point}, plus info fields (stratum, tags, d_bb, format, people, ev_loss_bb, mode, kinds,
  equivalent). EV in bb relative to folding (ICM nodes: $ converted at prize pool / field chips).
- `HVH-TRN2.job.json.gz` (inner HVH-TRN2.job.json sha256 `a69e67817eb5b2e35890c71cea40d6690e962540dbe6a8e4c44d335bdd549ab4`,
  68 MB unzipped; 5,623 hands, 6,091 nodes with the Horse's own cards known), in the form scripts/hvh48-audit-nodes.py
  writes. Actions carry publicNode for preflop and flop (deductions removed); usernames were not exported.
- `METHOD.md`, `summary.json`, `rfit.json`, `val_treys.json`, `val_icm.json`, `realised.json`, `tools/` (the auditor's
  own export, parse, model, engine, judge, validation and pack scripts).
- Export: 45,391 hands (every hand with a person, every SNG/Spin hand, abs(hashtext(id)) % 15 = 0 of the rest), 545
  tournaments, read-only transactions only.
