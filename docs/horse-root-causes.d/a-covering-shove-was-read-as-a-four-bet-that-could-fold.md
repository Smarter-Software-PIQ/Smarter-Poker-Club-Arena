---
group: Hold'em
options: [holdemTournamentCoveringShoveIsAnAllIn]
guards: [aCoveringShoveIsAnAllIn.law.test.ts]
---

### holdemTournamentCoveringShoveIsAnAllIn (cm-3334, 2026-12-26): a covering stack's all-in over a 3-bet was made a flat call

- Symptom: in the hand audit of one tournament the brain chose all-in over a 3-bet and the Horse called. On read hands (Nov 22 to Dec 21), hands below QQ+/AK at 20 to 40 bb effective: 0 of 3,727 all-ins where the Horse covered, 411 of 4,074 where he did not. About 140 a day.
- Why and how: two rules each do their own job and nothing tells the second what the first did. The tournament shove discipline (Oct 25) never lets a covering stack shove more than can be called: it writes the all-in as a `raise` to the deepest live opponent's total. Rule 4a of the premium rule (Oct 31) turns every sized raise over a 3-bet with a hand below QQ+/AK into a call, because such a 4-bet could fold. It looks only at the word `raise`, so an all-in in all but name was treated as a 4-bet bluff.
- Why it was not caught: on Nov 5 the worker refused 41 of these decisions as invalid receipts (jam to call). The repair taught the receipt check to accept the chain; nobody asked whether the chain itself was right. The laws of each rule test that rule alone.
- Cost, on read hands: the flat call against real all-ins of the same class and depth -1.14 +/- 0.77 bb. Where the Horse had put nothing in by choice the call returned -1.75 +/- 1.11 bb (n 185; fold = 0). Real all-ins in that cold spot returned +0.97 +/- 0.75 (n 224): not shown better than fold by 2 standard errors, so by the rule fixed beforehand the cold Horse folds. Not graded.
- Fix (behind the option, default OFF): the premium rule is given the shove discipline's own reading of the deepest live opponent, within that rule's 40 bb line. A raise to at least that much is an all-in: it stands where the Horse had entered the pot by choice; where he had not, he folds. The same at the commit door.
- Hardening: one reading of "covers" for both rules (`readShoveSpot`), so they cannot disagree again; the law runs both rules together through `HorseLogic.decide`, then the commit door and the worker's receipt check.
- Guard: the law above.

#### Looked at in the same trace and CLOSED: the small re-raise instead of an all-in at about 20 bb is not a leak

The same shove rule turns a re-raise all-in into a small re-raise above 25 bb. It was reported as losing 0.67 bb a hand. That compared unlike hands. Matched on hand class, seat, opener, callers and bounty it is -0.17 +/- 0.17; at 10 to 25 bb effective -0.18 +/- 0.15 (n 4,460); at the 25 bb line +0.42 +/- 0.32. 99 to JJ showed -1.22 +/- 0.43 but did not repeat (even days -0.28, odd days -1.61). Closed by lead-27 on 2026-12-26; do not open it a third time without new hands.
