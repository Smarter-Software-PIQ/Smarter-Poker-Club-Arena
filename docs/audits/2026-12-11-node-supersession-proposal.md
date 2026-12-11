# Proposal: retiring single verdicts of a frozen audited set (2026-12-11) — and why Job 1 does not justify any yet

Status: PROPOSAL for the lane lead's review. No audited set, verdict, row, law or DB rule is changed by this file.

## Procedure (what any retirement would need)

A frozen set is never edited. A verdict of one node may be retired only by an amendment file beside the set, listing
node keys, and only when all of the following hold for EACH listed node:

1. Independent method, frozen first: a method written and hashed before it judges the node, whose own pipeline
   reproduces its own frozen pack (verdicts and prices) on a sample before it is pointed at the old set.
2. All legal actions priced (including all-in), with that method's own tolerance; the old verdict is contradicted
   beyond that tolerance in the direction that matters (for a "newly wrong" node: the option's action is priced
   better than the recorded action by more than tol, or within tol of the best).
3. Not an exploit-price artefact: the contradiction holds in the restricted view (fold / call / all-in) and does not
   rest only on a pooled fold-rate price of a non-all-in raise.
4. Realised chips: where the hand played out under the disputed action, real-hand results agree in sign; over all
   retired nodes the mean (realised or real-hand EV) excludes zero at 2 SE. A node without such evidence is not retired.
5. Control: the same method run on the same set's nodes where the old audit is believed right must confirm the old
   audit there (it may not clear everything), reported with n.
6. Symmetry: a retired node is retired for every option's row on that set, both directions (fixed and newly wrong).

## Job 1 evidence (worker evidence2, lane lead-18; plan hashed ee4ee6a7... before judging)

HVH-TRN2 METHOD (sha 9f59b78a...) with the auditor's tools unchanged (frozen Dec 1-9 response cells, fitted realisation,
equity table); pipeline check 40 / 40 frozen HVH-TRN2 nodes reproduced exactly. Applied to the HVH48-E nodes of
holdemTournamentBlindDefenceIsRobustlyPriced (11 newly wrong, 3 fixed) and, as control, of
holdemTournamentBlindDefenceIsPriced (59 newly wrong, 7 fixed). EV in bb relative to fold; tol = max(0.5, 5% pot).

- Robust, 11 newly wrong: all 11 judged. The TRN2 method marks ALL 11 recorded actions MISTAKE (HVH48-E: OK). The
  option's action is never priced worse than the recorded one beyond tol: 7 equal, 4 better; mean EV(option) -
  EV(recorded) +1.19 +/- 0.54 (n 11). But under the pre-registered reading (option action within tol of the method's
  best, full view) only 3 of 11 are cleared: on all 11 the best action is a non-all-in 3-bet priced on POOLED fold
  rates (an exploit price). Restricted view (fold / call / all-in): 9 of 11 cleared. People in the hand: 3 nodes.
- Robust, 3 fixed: recorded fold MISTAKE 3 / 3; option better on 2, equal on 1; option best 0 / 3 full, 2 / 3 restricted.
- Control, 59 newly wrong: 52 judged (5 multiway, 2 mystery active unjudged). Option worse than recorded beyond tol on
  13, equal 25, better 14. The method agrees with the lane's own node-by-node analysis where the old audit was right
  (call -> fold: worse on 8 of 11, -0.63 +/- 0.04; raise -> call and raise -> fold: worse; re-jam calls: fold best on
  3 of 4 "fixed") and disagrees on raise -> all-in (+0.75 +/- 0.57, n 9; its response cells are sizing-blind). It does
  not clear the control wholesale (13 of 52 worse vs 0 of 11 for the robust option), so it is not simply lenient.
- Realised chips: 9 of the 11 robust recorded actions are folds (0 by construction; the option's alternative was never
  played); the 2 recorded calls realised +19.75 and -1.70 bb. No realised evidence on any option action.

## Conclusion

Conditions 1, 2 (4 of 11 nodes better beyond tol), 5 and partly 3 are met; condition 4 (realised chips) is met by no
node, and condition 3 fails in the full view on all 11. NO SUPERSESSION OF ANY HVH48-E VERDICT IS JUSTIFIED on this
evidence. What Job 1 does support is narrower: the HVH48-E "OK" verdicts on these 11 recorded actions are not reproduced
by an independent method that prices the all-in, so the 3 / 11 row is contested, not refuted. The robust option keeps
its HVH48-E row as recorded until evidence meeting condition 4 exists (for example a shadow run that plays the option's
action and records real-hand results on the same spot class).
