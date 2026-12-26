---
group: Hold'em tournaments, re-raised pots (rejam38, 2026-12-25)
options: [holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams]
guards:
  [
    server/src/engine/aFoldToAJamIsPricedOnTheJammersOwnShownJams.law.test.ts,
    server/src/engine/aFoldToAJamIsPricedOnTheJammersOwnShownJamsIsFast.law.test.ts,
    server/src/services/aJammersShownJamsReachADecisionOnlyAtTheNode.law.test.ts,
    server/src/engine/opponentHud/aShownJamRecordNeverPutsAProfileAtRisk.law.test.ts,
  ]
---

### A wide re-jammer was priced like everyone else (option built default OFF 2026-12-25 by PLO lead-26 worker rejam38)

- Symptom: in hold'em tournaments Horses fold to re-jams, and to jams over their 3-bets, hands that are calls against the players who make them: recorded folds to people Dec 1-24, 203 of 346 against a re-jam and 27 of 60 against a jam over a 3-bet.
- Cause 1 (the price): the jammer is priced on one stored table for every player (`HorseHoldemTournamentJamByRole`, about 95% Horse play). People's re-jams hold 19% premium hands against 36% stored. The table is right for Horses (the people cell applied to Horses loses 0.87 +/- 0.04 bb, n 17,215), so it cannot simply be replaced, and identity may never select a strategy.
- Cause 2 (the read): no public frequency separates the wide re-jammers (jamrole36: re-raise frequency, played share and raise share put people at 0.1 to 1.2% of every bucket). The hands a player SHOWED when such a jam was called do, and nothing kept them (`docs/horse-root-causes.d/a-players-own-shown-re-jams-were-kept-nowhere.md`, the record's own root cause).
- Cause 3 (the exit): most of the recorded folds leave the reference at fixed-strength exits (`p.three_bet_faced_fold`, `p.reraised_fold`: no range, no pot, no price), so even where the stored table itself prices a call the Horse folds (+3.35 +/- 0.29 bb a decision against Horse jammers, n 1,524, real cards).
- Fix (default OFF, adds calls only): `holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams`. At the one node (the standing answer is a fold, one opponent all in and nobody else live, his re-jam over the Horse's open or his jam over its 3-bet) and only where the decision carries his record with 8 or more shown jams, the fold is priced on the stored cell reweighted by his record (32 pseudo-jams at the stored cell), the Horse's exact equity, the engine's own all-in call price; it becomes the call where that price says call.
- Measured before the build (definitions and bars hashed before the prices; one reading each): Dec 1-24 +5.10 +/- 1.24 bb a changed decision (n 20, 8 people; failed its own sample bar of 30: development data); Nov 7-30, fresh and without look-ahead, +4.49 +/- 1.26 (n 7, 5 people); pooled +4.94 +/- 1.03 (n 27, 9 people). Control against Horse jammers: +0.12 +/- 0.28 on the read's own fold-to-call changes (n 470), +2.95 +/- 0.27 on every fold the rule turns (n 1,730). Every value against a person is modelled: a folded-to jam is never shown.
- Not built, on purpose: a rule that turns calls into folds (against Horses the read's call-to-fold changes lose 0.41 +/- 0.15, n 1,201); a departure gate (the Horses flagged as departing by chance read worse under the record).
- Why it got through: the table was fitted on every player with known cards, which is nine parts in ten the Horses' own play (`docs/horse-root-causes.d/a-pooled-fit-priced-people-with-the-horses-own-play.md`), and the grader that judged it saw the same population. Nothing compared the stored range with what each jammer had shown.
- HARDENING. The option's law (RED arms: no option, no record, under the gate, a record as the stored cell expects), its cost law, the law that the record reaches a decision only at the node and through one door, and the record's own law. The grade reads only decisions dealt after the bars were hashed (Chicago days from 2026-12-26).
- Gaps (open): the grade's Horse control covers about eight days (Horse-only hands are pruned); the option acts only once the record is released and backfilled; Cause 3 is wider than this node's gated jammers (nlh32's row).
