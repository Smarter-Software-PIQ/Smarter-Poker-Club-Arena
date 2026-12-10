---
group: Hold'em
options: [holdemTournamentAllInIsPricedOnOpponentPrizeEquity]
guards: [aHoldemTournamentAllInIsPricedOnOpponentPrizeEquity.law.test.ts]
---

### holdemTournamentAllInIsPricedOnOpponentPrizeEquity (PLO lead-17 worker nlh-icm, 2026-12-10): NLH tournament all-ins at pay jumps were priced near chips

Owner orders 2026-12-09 11:12 PM Chicago (full audit of No Limit Hold'em tournaments) and 2026-12-10 1:28 AM (fully build, fix and enhance).

- Symptom (AUDIT2, nlh-phase2, Horse-only tables Dec 1-9): at pay-jump stages Horses called jams at about the chip frequency. Last 15% before the money, big blind against a jam: 30.6% called against a Malmuth-Harville reference of 18.1% (n 134); 15-40% before the money, an opener against a re-jam: 60.9% against 24.7% (n 64); a covered big blind on the bubble: 26.8% against 8.1% (n 41, factor 1.85); under 10bb a covered big blind: 43.6% against 25.2% (n 156). Covered stacks did not tighten first in (25.8% on the bubble against 21.6% early). Covering stacks did keep pressure and short stacks did not fold into blinding out.
- Why and how: (1) `icmRisk` priced its risk against the largest stack in the whole field (`realIcmInputs` riskChips), not the opponent in the hand, and turns the factor into an additive premium of at most about 2 points where a factor of 1.5 moves an even-money call about 10 points; (2) the call against a lone jam up to 20bb and the open jam read the chip-EV Nash tables unless `nashPushFoldIcm` is on (off-only under the owner preflop range hold); (3) `payJumpBubbleFactor` is read by the all-in call price for re-jams and multiway pots, is live only within 1.15x the paid places, and returns null in PKO and mystery bounty events.
- Fix: `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` (default OFF). At a pay jump (in the money, final table, hand for hand, the near-bubble flag, within 1.4x the paid places; not satellites) `opponentPayJumpFactor` gives the pairwise factor between the Horse and the opponent in the hand (IcmModel.pairwiseBubbleFactor, both placed by identity in the context), moved toward 1 by the prize share of a bounty event; the Nash call reads it against the jammer, the all-in call price against the deepest player in the pot with the covered bounty in the price, the open jam against the deepest stack behind with the fold valued after one orbit of forced bets, and icmRisk against the deepest player in the hand. Under 1.05 nothing changes.
- Guard: `aHoldemTournamentAllInIsPricedOnOpponentPrizeEquity.law.test.ts`.
