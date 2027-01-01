---
group: Process Defects
kind: process
options: [holdemTournamentBigBlindCallIsPricedAtEffectiveDepth]
guards: [server/src/benchmark/aReplayedTournamentDecisionReachesThePrizeStep.law.test.ts]
---

### Every tournament replay judged a Horse without its prize step (nashfin3 found it, bbcall3 repaired it, 2026-12-28)

- Symptom: a replayed tournament decision never reached the prize arbiter (`evaluateTournamentUtility`). Each one was refused there with `state_contract`, while live the step answers most tournament decisions.
- Why and how: the arbiter runs only on a state with `pots`. The table sends them (`computeLivePots`); the stored public node does not keep them, and `HorseComplaintReplay.stateAt` did not say so or rebuild them. `withLiveChipState` rebuilt them from 2026-12-25 on for one harness, the guard replay, and no other caller had them. The step counted its refusal in a receipt nobody read on a replay.
- The second gap: the table marks a player who sits out, the stored node does not. The decision record holds his seat (`tc.h.mx`). While he has chips in the pot live's step is silent; the replay, not knowing him, answered.
- Fix, replay only: `stateAt` gives a tournament node the pots, the contestable pot and the variant rules by the engine's own functions, side pots included (`replayedChipFields`). `withSeatIds` makes them again on the new ids: pots left on the old ones are refused as invalid input. `withRecordedTournamentContext` marks the players the record names as sitting out. Without a record the state says `sitOuts: 'not_recorded'`. A cash node is unchanged.
- Measured on recorded decisions of Dec 26-27, on live's own draw with empty opponent memory: the step answered or was silent as live on 2,660 of 2,660, and the action was live's on 2,633 (99.0%). Taking the pots away again refused 1,375 of 1,375 of the second half with `state_contract`, but moved only 2 of those 1,375 answers; with the pots both are live's answer. Of the 219 tournament decisions in the repository's own stored fixtures none moves.
- Guard: `server/src/benchmark/aReplayedTournamentDecisionReachesThePrizeStep.law.test.ts`: 24 recorded decisions chosen by hash inside each class of what live did, the order of the ids, the sitting-out seats, side pots, the unchanged cash node.
- What this does not repair: a replay on the captured stage alone has no payout curve and no field stacks, so the step still has nothing to price there. It needs the recorded context. Finished tournament grades ran without the step and are not recounted here.
- Seen on the way, live and not touched here: the step refuses every satellite that keeps a left-over cash place as invalid input. The curve then holds one place more than the paid line (seats plus the left-over, 2026-12-08), and the check asks for as many places as the paid line. All 73 invalid inputs of the sample were of that kind, and live was silent on every one.
