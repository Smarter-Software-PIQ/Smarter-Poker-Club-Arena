---
group: Hold'em
options: [holdemTournamentAllInPriceCountsTheBounty]
guards: [aHoldemTournamentAllInPriceCountsTheBounty.law.test.ts]
---

### holdemTournamentAllInPriceCountsTheBounty (lane lead-20 nlh-bountycall, 2026-12-13): a knockout was worth nothing in a tournament all-in price

- Symptom: in PKO, flat knockout and active mystery bounty events a covering Horse folded calls of an all-in and first-in jams that the cash of the knockout makes profitable (source audit nlh7-icm-code, defect D1: 3,703 covering decisions a week with a person in the hand, 2,506 of them folds).
- Why and how: the bounty term of the all-in call price (`priceAllInCall`, `bountyChipValue`) was filled only under `holdemTournamentShortStackAndBountyIsPriced` or `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` (both OFF, both bundles with range reads or a prize factor), and the priced answer replaces the older bounty-aware strength pulls outright. The Nash caller table and the open-jam chart are chip-only and return before any bounty read. Reproduced: 9 bb to win 12.5 bb with 40% needs 41.9% and folds; with a head worth 5 bb it needs 34.0%.
- Fix: behind a new default-OFF option, the head alone (`HorseHoldemTournamentBountyHead.ts`): the cash a covered player's knockout pays now, in chips at (regular prize pool + bounty money still in play) / chips in play, joins the all-in call price; a chip-only chart's fold changes only where min(chip EV, 0) + head EV > 0.
- Guard: `aHoldemTournamentAllInPriceCountsTheBounty.law.test.ts` (the arithmetic against an independent calculation, scope, off is off, direction, no random draw, cost).
- Result (one pre-registered grade, 2026-12-13): on two held-out days it changed 1,454 of 25,559 bounty-event preflop decisions, all folds into calls (1,025) or first-in jams (429), 0 outside live-bounty covering spots; valued at the money actually paid, calls +1.432 +/- 0.265 big blinds (n 176) and jams +0.547 +/- 0.034 (n 423), with a person in the hand and without the most frequent person. Evidence NOT MET: 35 of 116 changed calls of a lone all-in sit below the price against the jammer's measured range (bar: 0), and the audited set HVH-TRN2 could not judge it (7 changes).
- Gap (open): the live context's prize pool during open entry is the pool collected so far or the guarantee (0.00 in a free-buy PKO until entry closes), not the pool that is paid, so the chip is priced too low and the head a median 1.44 times too high. A successor prices the chip on the pool that will be paid. The Horse's own re-raise all in is still decided by strength bars, with no head.
