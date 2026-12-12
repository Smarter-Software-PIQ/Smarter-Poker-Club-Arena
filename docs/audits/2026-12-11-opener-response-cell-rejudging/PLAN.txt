# Re-judging plan: the opener's answer to an all-in read by price and position (worker bd3, lead-19)
Written 2026-12-11 ~1:50 PM Chicago, BEFORE any node is judged with the corrected cell. One judging run per set; no rule changed after a result.

## What is already known (disclosure)
- evidence2 Job 1 (plan ee4ee6a7...): HVH-TRN2's method on RobustlyPriced's 11 HVH48-E newly-wrong nodes: full view 3 cleared / 8 not; restricted
  view 9 cleared / 2 not (f0d45a99, f4c3a8fc: fold > call where the all-in priced best). Control (BlindDefence's 59, 52 judged): restricted 37 / 15.
- bd3 (PR #13207): the opener's fold to a blind's jam measured by price and position (16,516 events 2026-11-20..12-09); with the ENGINE's own
  price the all-in at f0d45a99 / f4c3a8fc is below the call (measured fold 1.0% / 0.1%). No node has been judged by the AUDIT's method with
  a corrected cell: that is this plan. The expected direction on those two nodes is therefore known; nothing else is.

## The one change to the HVH-TRN2 method (METHOD.md sha256 9f59b78a..., tools on main docs/audits/2026-12-10-hvh-trn2/tools/, otherwise UNCHANGED)
METHOD section 4 keys every response cell on (pool, raises so far, facing all-in, role, faced-size bucket, players behind, depth bucket of the
actor's effective stack). When the hero's ALL-IN is priced, the opener's answer is read from that cell with no size bucket (facing all-in),
so a 9 bb jam and a 25 bb jam into the same deep opener read the same fold share.
CORRECTED CELL, applied in exactly one place (engine.Node.act_raise with jam=True, the responder s):
- s is the last aggressor, is not all in, his only voluntary action of the hand is a non-all-in raise made with no raise before it
  (his recorded cell has L = 0, category raise), one raise so far (d.nraise = 1) and nobody else has voluntarily entered (d.ent empty);
- his fold share is read from a table keyed on (pool H / P, his players behind when he opened: 1, 2, 3, 4+ [the audit's own bucket of his
  open cell: 1, 2, 3, and 4-5 / 6+ merged], the price the all-in lays him: Ar / (P + Ah + Ar) on street chips, matched = the smaller of the
  two players' stack + street bet, P the pot at the node; buckets < 0.28, 0.28-0.30, ..., 0.42-0.44, 0.44+ [the bd3 buckets]). No interpolation.
- the cell's value = MEAN OF PER-PLAYER fold shares (each player once), exactly the audit's rule; a cell is refused under the audit's own
  thresholds (fewer than 8 players or one player over 30% of its observations); fallback order: drop position (price only, same pool) ->
  the audit's ORIGINAL cell lookup for that responder (counted and reported as fallback_original). People are pooled apart from Horses
  as in the audit (people cells will mostly refuse and fall back; reported).
- the opponent's own record replaces the cell exactly as the audit does: >= 10 of his own observations in the cell used and
  |own - pool| > 2 SE on the fold share.
- everything else is the audit's: his calling range is the top (1 - fold) of his band, the equity table, realisation fit rfit.pkl, ICM,
  bounty, tolerance tol = max(0.5, 5% of the pot after the call), verdict rule, restricted view tool. Every other response lookup (players
  behind, a non-all-in raise's response, ranges) reads the audit's frozen freq.pkl. The response to a NON-all-in raise keeps its size bucket and is
  NOT changed here (out of scope: stated, so the full view is expected to keep pricing a non-all-in 3-bet best where it did).
Measurement (public actions only; export server/scripts/holdem-tournament-opener-fold-to-jam-fit/opener-fold-to-jam-export.sql: first-in non-all-in
raise, one all-in re-raise by ANY seat, nobody else in, the opener's answer; three or more dealt, not All-In-Or-Fold):
- Table E, for HVH48-E nodes (decisions 2026-11-18..19): events 2026-11-20 00:00 .. 2026-12-10 00:00 Chicago (already exported: bd3/fit/pull).
- Table T, for HVH-TRN2 nodes (decisions 2026-12-01..09): events 2026-11-20 00:00 .. 2026-12-01 00:00 Chicago (from the same export) plus
  2026-12-10 00:00 .. 2026-12-11 12:00 Chicago (exported after this plan is hashed, same SQL). Neither window holds a judged node.

## Pipeline check before judging (reported; a miss stops the run)
UNPATCHED: (a) the whole HVH-TRN2 selection re-judged from audit-trn2/data with the tools unchanged must reproduce the frozen pack
(HVH-TRN2.nodes.jsonl: verdict, kinds, tol) on every row; (b) the 66 HVH48-E nodes re-exported by evidence2's scripts and judged unpatched must
reproduce evidence2/job/job1-nodes.json (verdict and kinds) on every node.

## Job A: RobustlyPriced's 11 HVH48-E newly-wrong nodes, judged ONCE with the corrected cell (Table E)
Reading rule (evidence2's, same tolerance): a node is CLEARED if it is judged and the option's action is within tol of the best action;
CONFIRMED if the option's action is more than tol below the best; otherwise UNJUDGED.
- PRIMARY (the restricted view fold / call / all-in, the lead's gate for these sets): the 11 are cleared only if EVERY judged node of the 11 is
  cleared and none is unjudged for a new reason. Named expectation to test: f0d45a99 and f4c3a8fc.
- Full view (all actions): reported with the same rule; not the pass rule (the non-all-in 3-bet response is not corrected here).
- Also reported per node: old and new all-in price, the cell used (level, players, fold share, pool / own), option vs recorded action.
- The 3 fixed nodes of RobustlyPriced: reported the same way.

## Job B: control that the method is not lenient (same run as Job A)
- B1: BlindDefenceIsPriced's 59 HVH48-E newly-wrong nodes (52 judged by evidence2): option worse / equal / better than the recorded action
  beyond tol, and cleared / confirmed, old cell vs corrected cell. NOT LENIENT requires both: (i) restricted-view cleared share of the judged
  control nodes stays below 90% (old: 37 of 52); (ii) of the 11 call > fold changes (the class the lane's real-hand record shows losing:
  -0.18 +/- 0.06 bb, n 11) at least 8 are still judged WORSE than the recorded action (old: 8).
- B2: nodes the audit calls correct: on the whole HVH-TRN2 judged set (Table T), restricted view, the number of CORRECT verdicts that become
  MISTAKE and of MISTAKE that become CORRECT, and the MISTAKE share before and after. NOT LENIENT requires the corrected method's MISTAKE
  share to be at least 85% of the original's (a method that simply forgives would drop it far more). The flips are listed by stratum.
If B1 or B2 says lenient, Job A's result is reported as NOT EVIDENCE, whatever it is.

## Job C: how much of the audit sets moves (reported, no pass rule)
- HVH-TRN2 (Table T): verdict flips in the full and the restricted view of all judged rows; flips by stratum and by recorded action; how many
  decisions the corrected cell touches at all (the all-in price changes by more than 0.01 bb); the size of the change (median, p90).
- The committed scorer re-run, unchanged, on the existing replays (bd3/trn2/run1: RobustlyPriced and its successor; trn2-score/runs/main2:
  BlindDefence, Rejam, satellite Exactly, ShortHanded) against the corrected restricted and full node files: what each option's row WOULD read.
  These are not authority rows and are not written into any authority doc.
- HVH48-E: its own verdicts come from a different audit (fold / call only, flat 0.72 realisation, no response cell), so "flip under the
  corrected cell" is defined only for the nodes re-judged with the HVH-TRN2 method: the 66 scored nodes of Jobs A and B. Stated limit.

## Output
bd3/rejudge/RESULT.md with every number above; a docs PR (plan, hashes, result, a proposal for how a corrected cell would supersede the pooled
one). No law, scorer, authority row or switch is changed.
