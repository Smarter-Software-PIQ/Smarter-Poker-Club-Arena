---
group: Hold'em
options: [holdemFlopTurnCallReadsTheBettorChangeAware]
guards: [aHoldemFlopTurnCallReadsTheBettorChangeAware.law.test.ts]
---

### holdemFlopTurnCallReadsTheBettorChangeAware (lead-20 holdemreads20, 2026-12-13): the Hold'em read forgets a player's long record and splits it by table size

- Symptom (lane audit nlh7-cash, Dec 6-13): the stored frequency reads are accurate but short; facing pot-size turn and river bets the Horses fold 67-72% where a call breaks even at 47%.
- Why and how: every counter of `HorseOpponentExploit` decays with a 30-hand half-life (about 44 effective hands), so a 1,782-hand player is read on his last ~44 and 57% of decisions against people ran on a full window with older history forgotten; the counters are kept per table size (heads-up, 3-5, 6+), and 9% of decisions against people used the prior although the person's own record existed at another size. A fixed long half-life is not the answer either: the Omaha lifetime record (#13233) lost on one player's bluffing days.
- Fix: behind a new default-OFF option, the heads-up NLH cash flop/turn facing first bet is priced on a read that joins the recent window and the long-run HUD record by a measured change detector (the long record's weight grows with evidence and shrinks when the recent play differs beyond noise), a thin table size borrowing his other sizes by the measured shift, and the measured later-street cost; two-way, only where his read supports the change (`HorseHoldemChangeAwareRead.ts`).
- Guard: `aHoldemFlopTurnCallReadsTheBettorChangeAware.law.test.ts`.
- Result: not graded (bars hashed 2026-12-13; earliest grade 2027-01-11). Development data showed the reads add little to predicting a bettor's next bet beyond people's cell (49 players, 368 bets).
- Gap (open): the read is used by this decision only; every other Hold'em read still runs on the 30-hand window. The HUD record has no table-size split postflop, so borrowing applies to the frequency window only.
