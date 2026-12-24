---
group: Process Defects Found On The Way
options: [horseKnockoutHeadIsCurrentNextHand]
guards: [server/src/services/aKnockoutIsOnTheWinnersHeadAtTheNextDecision.law.test.ts]
---

### The head after a knockout was one hand old (PLO lead-24 worker evfix25, 2026-12-22)

- Symptom: in progressive-bounty tournaments the winner of a knockout was played against, on his next hand, at his old head: 380 of 460 audited cases (Dec 15-22), right one hand later. The head was too low by half the knocked-out head, for every seat deciding against him. Paid bounties were right (317 of 317).
- Why and how: a decision reads the heads from a cached read of the ledger. The audit blamed the cache's age (up to 60 s accepted). Measured, the ledger itself is behind: the elimination sweep settles a bounty a median 9.5 s after the hand, and the winner is dealt again after 7.2 s (7,442 knockouts of Dec 20-22: 63% not in the ledger at that deal). The settle path was built for money, which may be late but not wrong; the decision path took the same row as if it were current. Nothing compared the two clocks.
- Fix: the table that settles the hand names the knockout before it deals again; `TournamentPendingKnockouts.ts` applies the ledger's own split to the heads until a ledger read that started after the collection is published. Read by decisions only with `horseKnockoutHeadIsCurrentNextHand` on (default OFF): it changes live decisions.
- Guard: the law pins the split, the hold over an older ledger read, the hand-over to the ledger's value, that off is the same object, and the three call sites.
- Gap (open): the recorded public stage (`HorsePublicTournamentStage.ts`) still stores the ledger's heads; a replay of a hand dealt while a knockout was owed must rebuild them from the knockout rows.
- Found again while rebasing (engine27, 2026-12-23): #14177 moved the wake of the elimination sweep to the hand's commit when a seat busts. Merged line by line, the note would have stood after it, so a bounty could be collected before the table named the knockout. The note now stands before both wakes, and the law checks its place against every call of the callback, not against one.
