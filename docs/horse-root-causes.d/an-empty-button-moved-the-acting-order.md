---
group: NLH Tournament Positions (deadbtn, 2026-12-28)
options:
  [
    holdemTournamentBlindDefenceIsRobustlyPriced,
    holdemTournamentReraisedOpenerAllInIsRobustlyPriced,
  ]
guards:
  [
    aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.law.test.ts,
    server/src/engine/anEmptyButtonKeepsTheActingOrder.law.test.ts,
    server/src/engine/aSeatRoleComesFromTheBlindsReallyPosted.law.test.ts,
  ]
---

### With nobody on the button, two readers guessed who acts after the Horse (deadbtn, 2026-12-28)

- Symptom: none in play. Both readers are out of reach today: the prize utility reads only a complete tournament context, and an empty button closes it (`dead_button_atlas_unsupported`); the three prices are options with no live state. Found while planning to open that context.
- Why: `HorseLogic.phase7PlayersBehind` looked the button up among the dealt seats and, not finding it, took the lowest dealt seat. `actsAfterPostflop` in `HorseHoldemTournamentRaiseDefenceWiring.ts`, `HorseHoldemTournamentOpenerReraise.ts` and `HorseHoldemTournamentReraisedOpenerAllIn.ts`, three private copies of one function, answered "never after" on the same miss.
- How it got there: both were written for an occupied button. Tournaments moved to the dead-button rule on 2026-09-25. The dead small blind law of 2026-12-22 saw the gap, wrote it down as open and stepped over it, because its option was about the seat roles.
- Which check missed it: the 2026-12-22 law skipped these hands by name; the census of walks from the button counts a line that names the button, and the copies had given it the name `d`.
- Size: over every seating of three to eight dealt, `phase7PlayersBehind` was wrong in 3,113 of 8,640 unopened preflop seats and 7,051 of 8,640 flop seats with an empty button, and in none with the button dealt in.
- Fix (plain repair, no option): both read the shared ring (`HorseSeatRoles.seatRing`), which starts at the seat after the button whether or not anybody sits there; two of the three copies are one function, `actsAfterOnLaterStreets`.
- Guard: the law plays the hand to the flop with `HandController` and compares every reader with the order the engine asked the seats in; the 2026-12-22 law no longer skips the hands; a list of every lookup of the button among the dealt seats, local names included, with what a miss does.
- Gap (open): the copy in `HorseHoldemTournamentReraisedOpenerAllIn.ts` is still wrong. That file is the graded code of `holdemTournamentReraisedOpenerAllInIsRobustlyPriced` (Evidence MET 2026-12-26, no live switch row), so its repair is a new build with its own grade. That Evidence MET does not allow a switch: it priced empty-button hands wrongly, as out of position. The law lists the copy as a known fault.
- Gap (open): an empty button still closes the whole tournament context, so a Horse plays about 5% of its tournament decisions without the prize, stage and bounty facts. That is a change of play and comes as its own option.
