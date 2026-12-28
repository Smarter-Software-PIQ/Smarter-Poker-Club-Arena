---
group: Heads-Up And Commitment (lead-28, 2026-12-27)
options: [omahaTournamentHeadsUpBetNeedsHisFoldRate]
guards: [server/src/engine/anOmahaTournamentHeadsUpBetNeedsHisFoldRate.law.test.ts]
---

### In an Omaha tournament a bluff or a thin bet was a frequency table and a dice roll that read nothing about the opponent (bettor28, 2026-12-27)

Audit of one player's heads-up PLO4 Sit & Gos (2026-12-27): 21 river bluffs into him (he folded 10, the Horse lost the other 11, -63.5 big blinds), 21 thin turn bets (he folded 3, -60) and 14 turn bluffs (he folded 4, -21), while the Horses' value bets earned.

- Symptom: branches `o.river_bluff_table_bet`, `o.thin_bet` and `o.ft_bluff_table_bet` of `HorseLogic.ts`. Each is `fastRandom() < a table frequency`.
- Why it broke: the frequency is moved only by the deciding Horse's OWN reads of the opponent (`HorseMind.riverFoldRate`, `isStation`), which are empty in a 12-hand match, and no site asks what this opponent does when he is bet into. The priced twins of these sites (`omahaRiverBluffRollIsPriced`, `omahaFlopTurnBluffRollIsPriced`, `omahaThinValueBetIsPricedOnContinuingRange`) were built for PLO4/PLO5 cash (`omahaBluffRollIsPricedApplies` asks the cash scope) and are off; the priced river bluff that is on can only turn a final check into a bet. A rolled bet never meets a price in a tournament.
- Which check missed it: the laws of the cash options assert that a tournament is untouched. Nothing asserted that a tournament bluff reads the opponent at all.
- Fix (default OFF): `omahaTournamentHeadsUpBetNeedsHisFoldRate`. At the three rolled sites, turn and river, nothing to call, one opponent left: the rolled bet is made only if `F x P + (1 - F - R) x (w x (P + 2B) - B) - R x B` beats the checked-down pot `s x P` by 2% of the pot, with F this opponent's fold rate to a bet of that size (the engine's existing estimate: the equilibrium fold times people's measured multiplier, moved by his own lifetime public answers) and no fold credited when there is no answer on record anywhere. Otherwise the Horse checks there. It only restrains.
- A first build was wrong and was measured wrong before it was pushed: it asked EVERY turn and river bet. On the audited hands it checked 17 of 17 strong river bets (he had folded to 12 of them) and 10 of 25 river monster bets, and left every river bluff alone: a checked-down pot overstates what a check is worth for a hand that wins. The rule now asks only the bets that came from a dice roll; the value ladders run before those sites and are not asked.
- What the replay says, plainly: on the audited hands the option turns 10 of the 11 recorded turn bluffs and 5 of the 18 recorded thin turn bets into checks, and NONE of the recorded river bluffs: at his measured fold rate (he folded half his rivers) a river bluff is priced to stand. The audit's -63.5 big blinds on 21 river bluffs is not explained by his fold rate.
- Guard: the law decides a recorded turn bluff through `HorseLogic.decide`: bet by the roll with the option off, a check on every seed against a record that folds one answer in twenty, the decision before against one that folds nineteen in twenty; a recorded river monster bet is the decision before under every record; the arithmetic is asserted at its break-even points.
- Gap (open): the roll still decides whether a bluff is tried; a price that can also ADD bluffs (the cash twin) is not built for tournaments. People's fold multipliers were measured in cash.
