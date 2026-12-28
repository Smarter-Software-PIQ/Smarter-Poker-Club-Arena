---
group: NLH Tournament Positions (seatorder24, 2026-12-22)
options: [horseSeatRolesComeFromThePostedBlinds]
guards: [server/src/engine/aSeatRoleComesFromTheBlindsReallyPosted.law.test.ts]
---

### A dead small blind moved every seat role by one (seatorder24, 2026-12-22)

- Symptom: in the 2.4% of tournament hands whose small blind is dead the Horse in the big blind continued 18% against an open instead of 43%, and the first seat to act opened 27% instead of 19% (lane `newplayer24/REPORT.md`).
- Why: `HorseLogic.dealtSeatOrder` (and separate copies in `HorseTournamentPreflop.ts`, `GtoDecisionContext.ts`, `HorsePhase6Attribution.ts` and `phase7PlayersBehind`) derived the blinds by walking from the button: first seat after it the small blind, second the big blind. That holds only while the small blind is posted.
- How it got there: the walk was right when it was written. On 2026-09-25 tournaments moved to the dead-button rule (`deadButton.ts`): the big blind advances and the small blind can be nobody. `HandController` was told the blinds from then on and the decision state has carried the seats that posted (`gs.blindSeats`), but the readers written before it kept rebuilding them, and nothing compared a role with the chips on the table.
- Fix: one source, `server/src/engine/HorseSeatRoles.ts` (`seatRing`), read by all of them; where the small blind is dead it starts from the seat that posted the big blind and keeps the empty slot in its place. Default OFF.
- Guard: the law deals 36,144 layouts with the engine's own `HandController` and compares every role with the chips posted, not with a second formula; with the option off it fails in every hand with a dead small blind. A census of every place that counts seats from the button refuses a new one.
- Gap (closed 2026-12-28 for the acting order, `an-empty-button-moved-the-acting-order.md`): a button on an EMPTY seat with a posted small blind (about 5% of tournament hands, twice as common) was not this option: `phase7PlayersBehind` started from the wrong seat there and `actsAfterPostflop` in the raise-defence and re-raised-opener prices answered "out of position". Still open: the re-raised opener's all-in price (graded code), the solver label and the tournament continuation give no answer.
- Gap (open): the two simulated next hands (`HorseTournamentFutureGame.ts`, `HorseTournamentFutureHand.ts`) move the button instead of the blinds.
- Gap (open): outside the decision, one seat wrong with a dead small blind: the position badges (`projectHandState.ts`, button dealt in), who is moved next (`TableBalancer.ts`), and the statistics and reviews (`HorsePlayStats.ts`, `HorseHandReview.ts`).
- Gap (open): with the right role a stack under 15 bb plays the engine's usual push, re-shove and call ranges, which cost prize money near the money (simulation 10% from the money: -13.0 +/- 3.1 millionths of the prizes per seat dealt, 116,670 pairs). The misread hid part of that leak in these hands. The options that price it come first.
