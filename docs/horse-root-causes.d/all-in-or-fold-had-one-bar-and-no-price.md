---
group: NLH Tournament All-In-Or-Fold (aof24, 2026-12-22)
options: [holdemAllInOrFoldIsPricedOnMeasuredRanges]
guards: [server/src/engine/anAllInOrFoldDecisionIsPricedOnMeasuredRanges.law.test.ts]
---

### All-In-Or-Fold had one strength bar and no price (aof24, 2026-12-22)

Found 2026-12-22 as leak 7 of the lane's tournament preflop audit (`trnpre24/REPORT.md`: AK, JJ and QQ folded at 20 to 60 big blinds, 26 decisions), re-measured on every All-In-Or-Fold hand on file (720,118 decisions, lane `aof24/STEP1.md`).

- Symptom: JJ, QQ, KK and AK folded to an all-in at 16 to 40 bb gave up 4.8 to 6.1 bb each; folds to two or more all-ins 2.9 each (n 1,243); first-in folds 0.9 (n 1,983); and 7,692 all-ins in seven events were 0.6 bb worse than the fold.
- Why it broke: on Aug 30 the format got its own branch in `HorsePreflop.ts`, because a downstream coercion had turned every open into a shove. The branch reused the push/fold bars and added 0.006 per big blind over 12: right at the anchor, a guess everywhere else. It reads a strength number, not a range, not the pot beyond one step, not who is behind, not that two players are already in. The November price of an all-in call (`holdemTournamentAllInCallIsPriced`) reached the format only up to 25 bb, its own limit, and every later tournament option opens with `gs.allInOrFold === true` and stands aside, naming no owner.
- How it hid: when the branch was written no such table was running, so its law checks shape (monotone, never a sized raise), not value. The format went daily on Nov 6. The league could not deal it (its state hard-coded `allInOrFold: false`), so the one option written for it (`aofClosingSeatNashCall`) was refused a card, and until Dec 4 only hands with a person were kept.
- Fix: holdemAllInOrFoldIsPricedOnMeasuredRanges (default OFF, graded once).
- Hardening: the league deals All-In-Or-Fold (`LeagueGameContext.allInOrFold`: the live menu and the live coercion), so an option for the format can have a card. The option's law sweeps every depth the levels produce, first in and facing one, two and three all-ins, and fails where there is no price. The map of who prices each tournament format is built by worker satshort24 in its own pull request (not merged when this was written); its All-In-Or-Fold entry is handed over with this one (gap below).
- Caught while building: the first tables pooled hands with and without an ante, though an all-in of the same size is answered 2% of the time without one and 13% with one; the law found it (Q2s shoved at 35 bb). The first measurement left out a big blind who never had to act (a walk), which doubled the value of a first-in shove.
- Gap (open): a person who acts shoves 38% of hands first in at 28 bb and more, the Horses 8%. One table for everyone is the field's; no record of a player's own All-In-Or-Fold shoves exists. QQ and AK folded to a person's 60 bb shove stay folded until one does.
- Gap (open): the format map of satshort24 names no owner for All-In-Or-Fold until the handed-over entry is added.
- Gap (open): the standing owner hold on All-In-Or-Fold widening keeps the option off-only until the owner lifts it by name.
- Gap (open): satellites and bounty events dealt All-In-Or-Fold (none has run) keep the bar.
