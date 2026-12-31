---
group: Heads-Up And Commitment (lead-28, 2026-12-27)
options: [omahaTournamentFacingBetPriceReadsTheBettor]
guards:
  [
    server/src/engine/anOmahaTournamentFacingBetPriceReadsTheBettor.law.test.ts,
    server/src/engine/aPriceFacingAWagerNamesItsTournamentRead.law.test.ts,
    server/src/engine/theOmahaTournamentOptionsHoldWithOpponentMemoryOn.law.test.ts,
    server/src/services/theRecordReachesEveryGameAndFormat.law.test.ts,
  ]
---

### In an Omaha tournament the facing-bet price read nothing about the bettor (bettor28, 2026-12-27)

Owner, 2026-12-27, on one player's heads-up PLO4 Sit & Gos: the Horses are "gifting him free chips". Audit: he bet big (over two thirds of the pot, or all in) in 204 of 817 hands and the Horses folded 156 times; when called he showed two pair or better 40 times in 44.

- Symptom: the value rule (`omahaFacingBetEv`, ON) priced every one of those bets against one fixed stranger: a big river bet is the top 20% of holdings and 19% not value, for every player in every tournament. Repair 1a (#14772) brought the rule back below 14 big blinds; 40 of the 53 short big-bet folds stayed folds, because the price itself knew nothing of him.
- Why it broke: every read that makes the price the bettor's was written for PLO4/PLO5 cash and carries its own `!isTournamentMode(gs)` (`HorseLogic.ts`, `omahaFacingBetEvCount`: more than twenty such lines, among them people's measured shares, his bet frequency and his shown bets). When `omahaStrategyInTournaments` opened the value rule to tournaments on 2026-11-15 it opened the RULE through `omahaCashOnlyExcludes`; the READS were separate options with separate gates and none got a tournament twin. On top of that the lifetime record is not delivered to a tournament decision at all, and the deciding Horse's own memory is empty at the start of a 12-hand match.
- Which check missed it: each cash read has a law that it is silent in tournaments (so that a cash grade is not carried over untested). No law asked the converse: that a price which runs in a format names what it reads about the opponent there, or says it is blind.
- Fix (default OFF): `omahaTournamentFacingBetPriceReadsTheBettor`. PLO4/PLO5 tournaments, turn and river, a heads-up pot, a wager over 70% of the pot or an all-in: the value region and the non-value share are read from the bettor's public lifetime record (`HorseOmahaTournamentBettorRead.ts`): his rate of the street's first wager beside people's measured rate, and what he showed after his bets of the street beside people's measured strong share. The shown-hand bias is stated and corrected there (a turn shown hand counts half; an uncalled bet weighs nothing). Both ways; with no record the price before, exactly. Nothing is keyed on a player or on person against Horse.
- What the replays say, plainly: on that player's hands the read acted at 99 of 102 big wagers faced on the turn and river and changed ONE decision, a call that became a fold (63551628; the real call lost). His record is a bettor at people's rates who shows strong hands: the price says fold, as the owner's own numbers do (40 of 44). The option does not end the folding to his bets and should not: what remains is how tight the fixed table is for everybody (130 of 144 big wagers folded in 14 days of heads-up tournaments), which needs people's shares measured in tournaments, and the Horse's own bets into him.
- Guard: the law decides two recorded nodes through `HorseLogic.decide` with records built by the engine's own packet builder: the recorded call becomes a fold against a bettor who showed strong and stays a call against a frequent weak one; the recorded fold becomes a call against the frequent weak one and stays a fold against the strong one; no record, an empty record, another family's record and the option off are the decision before.
- Gap (open): the big-wager cells of the record (`sd.strongBig`, `vs.<street>.<line>.bg`) are not read: no people's rate is measured for them. The flop is not priced by this rule. The option was inert until its name stood on `HUD_OMAHA_TOURNAMENT_CONSUMERS` (2026-12-28): no tournament decision held the record it reads. `server/src/services/theRecordReachesEveryGameAndFormat.law.test.ts` holds that the packet arrives while it is on and not without it.
