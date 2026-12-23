---
group: Hold'em
options: [holdemCashPreflopAllInCallIsPriced]
guards:
  [
    aHoldemCashPreflopAllInCallIsPriced.law.test.ts,
    everyPreflopAllInDecisionReadsThePriceOrSaysWhyNot.law.test.ts,
  ]
---

### holdemCashPreflopAllInCallIsPriced (cashjam24, 2026-12-22): a cash Horse facing a preflop all-in compared its hand with a fixed bar and never read the price

- Symptom: in No Limit Hold'em cash, Horses that had already 3-bet folded hands like AJs, ATs, 99 and AQo to a loose person's all-in at prices of 0.22 to 0.43. Two independent measurements put it at about 200 +/- 70 bb in the week of Dec 15 and 70 to 90 bb in an ordinary week. Folds to tight players and to Horses' own all-ins were right.
- Why and how: (1) after three raises `HorsePreflop.ts` calls at a hand strength of 0.88 (0.93 deep) and jams at 0.95; the twelve replayed folds held 0.40 to 0.85. The pot odds are computed a few hundred lines above and used only by the any-two guard (15% or better) and as a small relief facing a 3-bet. (2) A cap of 30% / 35% of the stack, there to stop a light call that more betting can follow, also refused five of the twelve: the exception for an all-in that closes the betting stops at 40 big blinds effective, because the bar behind it reads no range and a wide bar deep would stack off light. A patch on a bar cannot say "call him, not her". (3) Nothing on this node read who had moved in: a player who enters 55% of pots and one who enters 20% met the same bar.
- Why tournaments priced it and cash did not: the priced call (`holdemTournamentAllInCallIsPriced`, 2026-11-19) came out of a tournament audit; its scope function requires a tournament, its ranges are push/fold tables to 25 big blinds, and its later corrections were all tournament options. No list said which formats and which roles of an all-in had a price, so the cash side was not a known gap, only an absent line. The cash audits looked at 3-bet and 4-bet frequencies and postflop money until Dec 22.
- Fix (behind the option, default OFF): at the last-to-act cash node against one loose all-in player the final answer is the price: equity against what loose people showed in that role, less the shown-only bias, 3 points over the exact price. Elsewhere the bars stand.
- Found on the way: a range built on shown hands overstates a call, because a shown all-in is one somebody called. Measured on Horses' all-ins (every card known) at 0.057 +/- 0.014 of equity on last-to-act folds, more than the 3-point margin. It is taken off the table, and it cuts the measured size of this leak: the folds this option turns are worth about 40 bb a week, about three fifths of what the shown hands suggested.
- Hardening: `everyPreflopAllInDecisionReadsThePriceOrSaysWhyNot.law.test.ts` lists every kind of preflop decision facing an all-in (format x role of the all-in x who is left), and each entry either names the option that prices it, proven by moving only the price and seeing the answer turn, or says why it is not priced. A kind of node missing from the list fails, and so does a new stack cap or strength bar on a call in `HorsePreflop.ts`.
- Guard: the two laws above.
- Gap (open): Lightning (a minimum VPIP there makes Horses read as loose), players still behind, a third player in the pot, heads-up tables, a 5-bet or later, and tight or unknown players are not priced in cash. The list says so entry by entry.
