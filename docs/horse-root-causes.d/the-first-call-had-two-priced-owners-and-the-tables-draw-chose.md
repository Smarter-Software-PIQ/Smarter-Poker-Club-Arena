---
group: NLH Tournament All-In Calls (coldcall24, 2026-12-22)
options:
  [
    holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead,
    holdemTournamentColdCallPricesThePlayersBehind,
    holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole,
  ]
guards:
  [
    server/src/engine/aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.law.test.ts,
    server/src/engine/aHorseOptionsOnOneDecisionDeclareTheirOrder.law.test.ts,
  ]
---

### The first call had two priced owners and the table's draw chose: the fix (coldcall30, 2026-12-26)

- Symptom: `holdemTournamentColdCallPricesThePlayersBehind` passed every value bar of its second grade (2026-12-26, hands of Dec 25) and was recorded Evidence NOT MET on determinism: 9 of 45,589 decisions had one answer with the option off and two answers over the seeds with it on. The finding and its measurement are recorded by lanes det28 and coldcall29 in `docs/horse-root-causes.d/the-first-caller-tables-draw-chose-between-two-priced-owners.md`; this record is the fix, and it closes that one's open gap "no law holds this pair to one owner".
- Why and how it broke: the first-caller table (`HorseLogic`, NASH CALL VS JAM) answers a lone first-in all in by a seeded draw. Two default-OFF options were each wired to ONE side of that draw. #14025 put the chip price with the players behind (`coldCallGivesWay`) inside the branch where the table drew the call. The knockout head (`holdemExactHeadChartCall`, reached from `holdemAllInCallReference`) was already wired to the branch where the table drew the fold. Each was correct alone and each law tested its option alone. Neither site knew the other existed: an option was attached to an outcome of a draw, not to the decision. When the knockout option was switched on (2026-12-24), a state where the chip price folds the call and the exact head calls the fold got the answer of whichever price the draw happened to ask. Most of the disagreement is not even drawn: the table's call probability is 0 in most of those chart cells, so the table folds on every seed, the knockout head calls, and the chip price was never asked (224 of the 235 conflict decisions of Dec 25).
- Which owner: measured before any code, by a rule hashed before any value was read (lane `coldcall29`): on 838 decisions of Dec 23 and Dec 25 where both prices apply, the knockout call loses 1.272 +/- 0.537 bb to the fold with heads counted (n 181, free-buy progressive knockout events). The chip price with the players behind owns.
- Fix (in code, default OFF): `holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead`, the successor of #14025's option. The price is asked of the first call whoever made it. `coldCallGivesWay` takes the call it is asked about (`table_call` or `head_call`), and ONE hand-off, `coldCallOwnsTheHeadChartCall`, is asked by each of the four bounty-head chart-call prices where its price would turn the table's fold into the call and before it takes the decision. The price reads the state alone, so the answer is one function of the state: where the call loses, the fold, whatever the table drew. Option off: both functions return false first and nothing is read. The predecessor is unchanged and stays OFF.
- Guard (the law, fails on the old wiring): `aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.law.test.ts` runs `HorseLogic.decide` with the knockout option ON on every recorded real No Limit Hold'em tournament decision of the repository and on built first calls in bounty events, over 16 seeds: wherever the option-off arm has one answer the on arm has one (bar B8), and the pair is whole one seed at a time (bar B14L, `server/src/testing/optionPairPerSeed.ts`). The same two readings run on the predecessor inside the law and must FIND the draw and the broken seeds there, so the law cannot pass by being blind. It also holds: option off is byte-identical, only a call becomes the fold, the hand-off's receipt, the cost.
- Guard (the record): `docs/horse-option-preemption.json` holds the pair (first this option, then the knockout option) with the line of `holdemExactHeadChartCall` that asks the hand-off as its site; `aHorseOptionsOnOneDecisionDeclareTheirOrder.law.test.ts` fails if that line is removed or the function stops standing aside.
- Guard (process, lane rule from 2026-12-26): every pair and regression bar of a new option is replayed with the switch rows live on the day its bars are hashed. This option's bars are (B0c, B8, B14, B15).
- Gap (open): the first-caller table's draw is still there with the option-off code. Any future option wired to one outcome of it, beside an option wired to the other, meets the same way; this law holds the one pair that exists. `horsePreflopIsPricedNeverRolled` (default OFF) removes the draw itself.
- Gap (open): the owner is measured where heads can be valued (free-buy progressive knockout events); in paid bounty events it is assumed. The grade reports those apart (bar B13r).
- Gap (open): on a decision the hand-off folds, the knockout option's note still reports what its price found (`changed true`); a reader must take the owner from this option's note or receipt. The grade job's reader does.
