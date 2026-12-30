---
group: Hold'em tournaments, heads-up (huopen3, 2026-12-28)
options: [holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice]
guards:
  [
    server/src/engine/aHeadsUpShortBigBlindCallsASmallOpen.law.test.ts,
    server/src/engine/aHeadsUpShortBigBlindCallsASmallOpenIsFast.law.test.ts,
  ]
---

### Heads-up, the short big blind had no call (option built default OFF 2026-12-28 by PLO lead-28 worker huopen3)

- Symptom (hand history Nov 14 to Dec 13 2026, heads-up no-limit hold'em tournament hands, actions and stacks only): the big blind a Horse with the short or level stack, facing a first-in raise that is not all in (mean 2.1 big blinds), 15 big blinds or less in play: 615 decisions, 502 folds (82%), 112 all-ins, ONE call. The same seat at 20 to 25 big blinds calls 64%.
- The price: 1.1 big blinds to win 3.1 or more. The repo's solved chip-EV tables (`HorseHoldemTournamentRaiseDefenceSolved`, heads-up, open to 2.1) call 26 to 32% there without an ante and 37 to 45% with a 1 big blind ante, and fold 34 to 36% and 11 to 17%.
- Cause: `HorsePreflop.ts`, the node `pushFoldNlh`. Two- and three-handed, facing action, `v82FacingJamZone` (under 15 big blinds on the hand-start depth) sends the hand to jam-or-fold, and that node has no call branch for a tournament: it moves in over a fixed strength bar (0.72) or folds. Nothing prices the call. The depth it reads is the right one here (the Horse is the short stack); the missing thing is the answer.
- How it came to be: the node was written for the first-in question ("never open-limp off a push-fold stack") and then used for facing a raise too, where calling 1.1 big blinds commits nothing. The live option that prices this seat (`huBbDefendsUnreadToPrice`) starts at 20 big blinds.
- Tried before, each graded once and dead: `holdemTournamentHeadsUpBigBlindDefenceIsPriced`, `holdemTournamentShortHandedBlindsArePriced`, `holdemTournamentShortHandedBlindsReadTheOpener`, `holdemTournamentShortStackAndBountyIsPriced`. All four re-decided the whole node and added all-ins priced on a fold rate; the third folded nothing at all. Their verdicts were read before this option was designed.
- Fix (default OFF, not graded): `holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice`. The last two players, one raise of 3 big blinds or less, under 20 big blinds in play: a fold becomes the call where the lower of two measured shares of the pot is worth more than 0.10 big blinds. No all-in is added, nothing but a fold is replaced.
- Not repaired: the missing all-ins (live 18%, the solved tables 34 to 47%).
- HARDENING. The law asks all 169 hands at four depths, on and off, and holds that exactly the folds whose price pays are calls, by its own arithmetic (RED before the option); that no all-in or raise is added or removed; that the fold share never drops more than 5 points below the solved table's (the third predecessor's fault); and that with an option on that owns the whole node this one adds nothing.
